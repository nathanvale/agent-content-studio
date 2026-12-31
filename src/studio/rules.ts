import { artifactKinds } from "../artifact/rules.ts";
import type { JobKey } from "../artifact/rules.ts";
import { setupCommand } from "../doctor/rules.ts";
import type { Check, Fix } from "../doctor/rules.ts";
import type { Parsed, Refused } from "../pack/rules.ts";
import type { ResolvedSettings } from "../settings/rules.ts";

export type SignInState =
  | { readonly kind: "signed-in"; readonly account: string }
  | { readonly kind: "expired" }
  | { readonly kind: "signed-out" };

export type Job =
  | {
      readonly state: "queued" | "running";
      readonly key: JobKey;
      readonly requestKey: string;
    }
  | {
      readonly state: "completed";
      readonly key: JobKey;
      readonly requestKey: string;
      readonly audio: Uint8Array;
    }
  | {
      readonly state: "failed";
      readonly key: JobKey;
      readonly requestKey: string;
      readonly reason: string;
    };

type CompletedJob = Extract<Job, { readonly state: "completed" }>;

export type JobEnding =
  | { readonly kind: "unconfirmed" }
  | {
      readonly kind: "refused";
      readonly causeCode:
        | "DOMAIN_JOB_LIMIT_REACHED"
        | "DOMAIN_SOURCE_CHANGED"
        | "DOMAIN_SETTINGS_CHANGED"
        | "DOMAIN_JOB_NOT_LISTED"
        | "DOMAIN_JOB_NOT_RECORDED"
        | "DOMAIN_STATE_UNREADABLE";
      readonly message: string;
    }
  | { readonly kind: "pending"; readonly job: Job }
  | { readonly kind: "failed"; readonly job: Job; readonly reason: string }
  | { readonly kind: "completed"; readonly job: CompletedJob };

function refuse(cause: string, repair: string): Refused {
  return { ok: false, cause, repair };
}

export function decideSignIn(state: SignInState): Parsed<"signed-in"> {
  switch (state.kind) {
    case "signed-in":
      return { ok: true, value: "signed-in" };
    case "expired":
      return refuse(
        "The Studio Account's sign-in expired",
        `Run ${setupCommand} at this Mac's own screen, or through screen sharing, to sign in to the Studio again, then run this command again.`,
      );
    case "signed-out":
      return refuse(
        "No Studio Account is signed in",
        `Run ${setupCommand} at this Mac's own screen, or through screen sharing, to sign in to the Studio, then run this command again.`,
      );
    default: {
      const unhandled: never = state;
      return unhandled;
    }
  }
}

export function decideJobEnding(job: Job): JobEnding | undefined {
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

type JobStartDecision =
  | { readonly kind: "create" }
  | { readonly kind: "resume" }
  | ({ readonly kind: "refuse" } & Refused);

export function decideJobStart(found: {
  readonly existing: boolean;
  readonly active: number;
  readonly limit: number;
}): JobStartDecision {
  if (found.existing) return { kind: "resume" };
  if (found.active < found.limit) return { kind: "create" };
  return {
    kind: "refuse",
    ...refuse(
      `The Studio already runs ${String(found.active)} Jobs, its limit of ${String(found.limit)}`,
      "Wait for a running Job to finish (state report lists them), then run this command again.",
    ),
  };
}

export function decideSourceMatch(
  recorded: string | null,
  current: string,
): Parsed<"same"> {
  return recorded === null || recorded === current
    ? { ok: true, value: "same" }
    : refuse(
        "The Source changed since this Run's Studio Job was created",
        "Run artifact make without --run to start a new Run for the changed Source, or restore the Source and run the same command again.",
      );
}

type JobMismatch = Refused & {
  readonly causeCode: "DOMAIN_JOB_NOT_LISTED" | "DOMAIN_JOB_NOT_RECORDED";
};

export function decideListedJob(
  recorded: JobKey,
  listed: Job | undefined,
): { readonly ok: true; readonly value: Job } | JobMismatch {
  if (listed === undefined)
    return {
      causeCode: "DOMAIN_JOB_NOT_LISTED",
      ...artifactKinds["audio-overview"].missingJob(recorded),
    };
  return listed.key.text === recorded.text
    ? { ok: true, value: listed }
    : {
        causeCode: "DOMAIN_JOB_NOT_RECORDED",
        ...refuse(
          `The Studio lists Job ${listed.key.text} for this request, and user state records Job ${recorded.text}, so the listed Job is not the one this Run made`,
          "Start a new Run: run artifact make without --run, and promote the new Preview.",
        ),
      };
}

export function decideJobRecorded(job: {
  readonly recorded: { readonly jobKey: JobKey | null } | null;
  readonly listed: Job | undefined;
}): { readonly ok: true; readonly value: "bound" | "stale" } | JobMismatch {
  const { recorded, listed } = job;
  if (recorded === null)
    return listed === undefined
      ? { ok: true, value: "bound" }
      : {
          causeCode: "DOMAIN_JOB_NOT_RECORDED",
          ...refuse(
            "The Studio lists a Job for this request, and user state has no record of it, so nothing proves the Job was made from this Source and these Settings",
            "Start a new Run: run artifact make without --run, and promote the new Preview.",
          ),
        };
  if (recorded.jobKey === null)
    return { ok: true, value: listed === undefined ? "stale" : "bound" };
  const proved = decideListedJob(recorded.jobKey, listed);
  return proved.ok ? { ok: true, value: "bound" } : proved;
}

export type StudioSettings = Readonly<Record<string, string>>;

export function studioSettingsOf(settings: ResolvedSettings): StudioSettings {
  const pairs: [string, string][] = [
    ["archetype", settings.archetypes[0].name],
    ...settings.values.map((setting): [string, string] => [
      setting.name,
      setting.value,
    ]),
  ];
  return Object.fromEntries(pairs);
}

export function decideSettingsMatch(
  recorded: StudioSettings | null,
  current: StudioSettings,
): Parsed<"same"> {
  if (recorded === null) return { ok: true, value: "same" };
  const names = [
    ...new Set([...Object.keys(recorded), ...Object.keys(current)]),
  ].toSorted();
  const changed = names.filter((name) => recorded[name] !== current[name]);
  return changed.length === 0
    ? { ok: true, value: "same" }
    : refuse(
        `The Settings the Studio receives changed since this Studio Job was created (${changed.map((name) => `${name}: ${recorded[name] ?? "none"} to ${current[name] ?? "none"}`).join("; ")}), so its audio would not match the Settings recorded with it`,
        `Restore ${changed.join(", ")} to the value the Job was made with and run the same command again, or start a new Run with artifact make without --run.`,
      );
}

type WaitDecision =
  | { readonly kind: "poll"; readonly afterMilliseconds: number }
  | { readonly kind: "stop" };

export function decideWait(clock: {
  readonly started: number;
  readonly now: number;
  readonly timeoutMilliseconds: number;
  readonly pollMilliseconds: number;
}): WaitDecision {
  const left = clock.started + clock.timeoutMilliseconds - clock.now;
  if (left <= 0) return { kind: "stop" };
  return {
    kind: "poll",
    afterMilliseconds: Math.min(left, clock.pollMilliseconds),
  };
}

export function studioChecks(look: Check["look"], fix?: Fix): readonly Check[] {
  return [
    {
      id: "studio.signed-in",
      requires: [],
      settings: ["studio-account"],
      ...(fix === undefined ? {} : { fix }),
      look,
    },
  ];
}
