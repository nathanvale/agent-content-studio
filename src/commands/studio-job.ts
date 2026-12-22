import type { ScopeDeclaration } from "agent-cli-kernel/addons/state";
import type { ArtifactKey } from "../artifact/rules.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import type { Source } from "../catalogue/source.ts";
import type { ResolvedSettings } from "../settings/rules.ts";
import type { JobRequest, StudioPort } from "../shared/ports.ts";
import {
  decideJobEnding,
  decideJobRecorded,
  decideJobStart,
  decideListedJob,
  decideSettingsMatch,
  decideSourceMatch,
  decideWait,
  studioSettingsOf,
} from "../studio/rules.ts";
import type { Job, JobEnding } from "../studio/rules.ts";
import type { Wiring } from "./wiring.ts";
import { completedFrom } from "./change-ending.ts";

const defaultTimeoutSeconds = 900;

function timeoutOf(seconds: number | undefined): number {
  return (seconds ?? defaultTimeoutSeconds) * 1000;
}

type JobRecorder = {
  record<T>(
    effect: "job.start",
    operation: () => Promise<T>,
    readBack: (result: T) => Promise<boolean>,
  ): Promise<T>;
};

type JobRefused = Extract<JobEnding, { readonly kind: "refused" }>;

type JobPlan = {
  readonly studio: StudioPort;
  readonly catalogue: Catalogue;
  readonly wiring: Pick<Wiring, "clock" | "pollMilliseconds">;
  readonly requestKey: string;
  readonly source: Source;
  readonly settings: ResolvedSettings;
  readonly timeoutSeconds: number | undefined;
  readonly signal: AbortSignal;
};

type Binding = {
  readonly requestKey: string;
  readonly sourceSha256: string;
  readonly settings: ResolvedSettings;
};

export function jobCoordination(
  key: ArtifactKey,
  studio: StudioPort,
): ScopeDeclaration {
  return {
    resources: [
      { resource: "artifact", key: key.text },
      { resource: "studio", key: studio.capabilities.studio },
    ],
  };
}

export async function admitJob(
  studio: StudioPort,
  catalogue: Catalogue,
  request: Binding,
): Promise<
  { readonly kind: "admitted"; readonly existing: Job | undefined } | JobRefused
> {
  const recorded = catalogue.job(request.requestKey);
  if (recorded.kind === "unreadable")
    return {
      kind: "refused",
      causeCode: "DOMAIN_STATE_UNREADABLE",
      message: `${recorded.reason}. The Job record of this Run cannot be read, so its Source cannot be checked.`,
    };
  const found = recorded.kind === "found" ? recorded.value : null;
  const existing = await studio.findJob(request.requestKey);
  const bound = decideJobRecorded({ recorded: found, listed: existing });
  if (!bound.ok)
    return {
      kind: "refused",
      causeCode: bound.causeCode,
      message: `${bound.cause}. ${bound.repair}`,
    };
  const binding = bound.value === "stale" ? null : found;
  const match = decideSourceMatch(
    binding?.sourceSha256 ?? null,
    request.sourceSha256,
  );
  if (!match.ok)
    return {
      kind: "refused",
      causeCode: "DOMAIN_SOURCE_CHANGED",
      message: `${match.cause}. ${match.repair}`,
    };
  const settingsMatch = decideSettingsMatch(
    binding?.studioSettings ?? null,
    studioSettingsOf(request.settings),
  );
  if (!settingsMatch.ok)
    return {
      kind: "refused",
      causeCode: "DOMAIN_SETTINGS_CHANGED",
      message: `${settingsMatch.cause}. ${settingsMatch.repair}`,
    };
  const active = existing ? [] : await studio.activeJobs();
  const decision = decideJobStart({
    existing: existing !== undefined,
    active: active.length,
    limit: studio.capabilities.concurrentJobLimit,
  });
  if (decision.kind === "refuse")
    return {
      kind: "refused",
      causeCode: "DOMAIN_JOB_LIMIT_REACHED",
      message: `${decision.cause}. ${decision.repair}`,
    };
  return { kind: "admitted", existing };
}

async function recordJob(
  transaction: JobRecorder,
  plan: JobPlan,
  existing: Job | undefined,
): ReturnType<typeof completedFrom<Job>> {
  const { studio, catalogue, requestKey, source } = plan;
  const request: JobRequest = {
    requestKey,
    sourceName: source.name,
    sourceText: source.text,
    settings: studioSettingsOf(plan.settings),
  };
  const binding = {
    requestKey,
    studio: studio.capabilities.studio,
    sourceSha256: source.sha256,
    studioSettings: studioSettingsOf(plan.settings),
  };
  return completedFrom(
    (readBack) =>
      transaction.record(
        "job.start",
        async () => {
          if (existing === undefined)
            await catalogue.writeJob({ ...binding, jobKey: null });
          const made = existing ?? (await studio.createJob(request));
          await catalogue.writeJob({ ...binding, jobKey: made.key });
          return made;
        },
        readBack,
      ),
    async (made) => {
      const written = catalogue.job(requestKey);
      const listed = await studio.findJob(requestKey);
      return (
        written.kind === "found" &&
        written.value.jobKey?.text === made.key.text &&
        listed?.key.text === made.key.text
      );
    },
  );
}

export async function recordAndWait(
  transaction: JobRecorder,
  plan: JobPlan,
): Promise<JobEnding> {
  const admitted = await admitJob(plan.studio, plan.catalogue, {
    requestKey: plan.requestKey,
    sourceSha256: plan.source.sha256,
    settings: plan.settings,
  });
  if (admitted.kind === "refused") return admitted;
  const started = await recordJob(transaction, plan, admitted.existing);
  if (started.kind === "unconfirmed") return started;
  const recorded = started.value;
  const { clock, pollMilliseconds } = plan.wiring;
  const timeoutMilliseconds = timeoutOf(plan.timeoutSeconds);
  const startedAt = clock.now();
  let job = recorded;
  for (;;) {
    const ending = decideJobEnding(job);
    if (ending !== undefined) return ending;
    const decision = decideWait({
      started: startedAt,
      now: clock.now(),
      timeoutMilliseconds,
      pollMilliseconds,
    });
    if (decision.kind === "stop" || plan.signal.aborted)
      return { kind: "pending", job };
    await clock.wait(decision.afterMilliseconds, plan.signal);
    if (plan.signal.aborted) return { kind: "pending", job };
    const polled = decideListedJob(
      recorded.key,
      await plan.studio.findJob(plan.requestKey),
    );
    if (!polled.ok)
      return {
        kind: "refused",
        causeCode: polled.causeCode,
        message: `${polled.cause}. ${polled.repair}`,
      };
    job = polled.value;
  }
}
