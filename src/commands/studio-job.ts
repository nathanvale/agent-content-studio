import type { Catalogue } from "../catalogue/catalogue.ts";
import type { Source } from "../catalogue/source.ts";
import type { ResolvedSettings } from "../settings/rules.ts";
import type { JobRequest, StudioPort } from "../shared/ports.ts";
import { jsonBytes } from "../catalogue/store.ts";
import { sha256Of } from "../keep/rules.ts";
import {
  decideJobEnding,
  decideJobRecorded,
  decideJobStart,
  decideSettingsMatch,
  decideSourceMatch,
  decideWait,
} from "../studio/rules.ts";
import type { Job, JobEnding } from "../studio/rules.ts";
import type { Wiring } from "./wiring.ts";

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

function settingsSha256Of(settings: ResolvedSettings): string {
  return sha256Of(jsonBytes(settings));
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
  const match = decideSourceMatch(
    recorded.kind === "found" ? recorded.value.sourceSha256 : null,
    request.sourceSha256,
  );
  if (!match.ok)
    return {
      kind: "refused",
      causeCode: "DOMAIN_SOURCE_CHANGED",
      message: `${match.cause}. ${match.repair}`,
    };
  const settingsMatch = decideSettingsMatch(
    recorded.kind === "found" ? recorded.value.settingsSha256 : null,
    settingsSha256Of(request.settings),
  );
  if (!settingsMatch.ok)
    return {
      kind: "refused",
      causeCode: "DOMAIN_SETTINGS_CHANGED",
      message: `${settingsMatch.cause}. ${settingsMatch.repair}`,
    };
  const existing = await studio.findJob(request.requestKey);
  const bound = decideJobRecorded({
    recorded: recorded.kind === "found",
    listed: existing !== undefined,
  });
  if (!bound.ok)
    return {
      kind: "refused",
      causeCode: "DOMAIN_JOB_NOT_RECORDED",
      message: `${bound.cause}. ${bound.repair}`,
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
): Promise<Job | undefined> {
  const { studio, catalogue, requestKey, source } = plan;
  const request: JobRequest = {
    requestKey,
    sourceName: source.name,
    sourceText: source.text,
    settings: plan.settings,
  };
  const binding = {
    requestKey,
    studio: studio.capabilities.studio,
    sourceSha256: source.sha256,
    settingsSha256: settingsSha256Of(plan.settings),
  };
  let confirmed = false;
  const job = await transaction.record(
    "job.start",
    async () => {
      if (existing === undefined)
        await catalogue.writeJob({ ...binding, jobKey: null });
      const made = existing ?? (await studio.createJob(request));
      await catalogue.writeJob({ ...binding, jobKey: made.key });
      return made;
    },
    async (made) => {
      const written = catalogue.job(requestKey);
      const listed = await studio.findJob(requestKey);
      confirmed =
        written.kind === "found" &&
        written.value.jobKey?.text === made.key.text &&
        listed?.key.text === made.key.text;
      return confirmed;
    },
  );
  return confirmed ? job : undefined;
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
  const recorded = await recordJob(transaction, plan, admitted.existing);
  if (recorded === undefined) return { kind: "unconfirmed" };
  const { clock, pollMilliseconds } = plan.wiring;
  const timeoutMilliseconds = timeoutOf(plan.timeoutSeconds);
  const started = clock.now();
  let job = recorded;
  for (;;) {
    const ending = decideJobEnding(job);
    if (ending !== undefined) return ending;
    const decision = decideWait({
      started,
      now: clock.now(),
      timeoutMilliseconds,
      pollMilliseconds,
    });
    if (decision.kind === "stop" || plan.signal.aborted)
      return { kind: "pending", job };
    await clock.wait(decision.afterMilliseconds, plan.signal);
    if (plan.signal.aborted) return { kind: "pending", job };
    const polled = await plan.studio.findJob(plan.requestKey);
    if (polled === undefined)
      return {
        kind: "failed",
        job,
        reason: "The Studio no longer lists the Job.",
      };
    job = polled;
  }
}
