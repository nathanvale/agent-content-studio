import { decideWait } from "../artifact/rules.ts";
import type { ResolvedSettings } from "../settings/rules.ts";
import type { Job, JobRequest, StudioPort } from "../shared/ports.ts";
import type { Catalogue } from "./catalogue.ts";
import { timeoutOf } from "./make-flags.ts";
import type { Source } from "./source.ts";
import type { Wiring } from "./wiring.ts";

export type CompletedJob = Extract<Job, { readonly state: "completed" }>;

export type JobEnding =
  | { readonly kind: "unconfirmed" }
  | { readonly kind: "pending"; readonly job: Job }
  | { readonly kind: "failed"; readonly job: Job; readonly reason: string }
  | { readonly kind: "completed"; readonly job: CompletedJob };

type JobRecorder = {
  record<T>(
    effect: "job.start",
    operation: () => Promise<T>,
    readBack: (result: T) => Promise<boolean>,
  ): Promise<T>;
};

type JobPlan = {
  readonly start: {
    readonly studio: StudioPort;
    readonly existing: Job | undefined;
  };
  readonly catalogue: Catalogue;
  readonly wiring: Pick<Wiring, "clock" | "pollMilliseconds">;
  readonly requestKey: string;
  readonly source: Source;
  readonly settings: ResolvedSettings;
  readonly timeoutSeconds: number | undefined;
  readonly signal: AbortSignal;
};

function requestOf(plan: JobPlan): JobRequest {
  return {
    requestKey: plan.requestKey,
    sourceName: plan.source.name,
    sourceText: plan.source.text,
    settings: plan.settings,
  };
}

async function recordJob(
  transaction: JobRecorder,
  plan: JobPlan,
): Promise<Job | undefined> {
  const { catalogue, requestKey } = plan;
  const { studio } = plan.start;
  let confirmed = false;
  const job = await transaction.record(
    "job.start",
    async () => {
      const made =
        plan.start.existing ?? (await studio.createJob(requestOf(plan)));
      await catalogue.writeJob({
        requestKey,
        jobId: made.id,
        studio: studio.capabilities.studio,
      });
      return made;
    },
    async (made) => {
      const written = catalogue.job(requestKey);
      const listed = await studio.findJob(requestKey);
      confirmed =
        written.kind === "found" &&
        written.value.jobId.text === made.id.text &&
        listed?.id.text === made.id.text;
      return confirmed;
    },
  );
  return confirmed ? job : undefined;
}

function settled(job: Job): JobEnding | undefined {
  switch (job.state) {
    case "queued":
    case "running":
      return undefined;
    case "completed":
      return { kind: "completed", job };
    case "failed":
      return { kind: "failed", job, reason: job.reason };
    default: {
      const unhandled: never = job;
      return unhandled;
    }
  }
}

export async function recordAndWait(
  transaction: JobRecorder,
  plan: JobPlan,
): Promise<JobEnding> {
  const recorded = await recordJob(transaction, plan);
  if (recorded === undefined) return { kind: "unconfirmed" };
  const { clock, pollMilliseconds } = plan.wiring;
  const timeoutMilliseconds = timeoutOf(plan.timeoutSeconds);
  const started = clock.now();
  let job = recorded;
  for (;;) {
    const ending = settled(job);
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
    const polled = await plan.start.studio.findJob(plan.requestKey);
    if (polled === undefined)
      return {
        kind: "failed",
        job,
        reason: "The Studio no longer lists the Job.",
      };
    job = polled;
  }
}
