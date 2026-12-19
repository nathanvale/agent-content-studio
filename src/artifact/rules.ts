import type { Parsed, Refused } from "../settings/rules.ts";

const idPattern = /^[a-z0-9][a-z0-9-]{2,63}$/;

function refuse(cause: string, repair: string): Refused {
  return { ok: false, cause, repair };
}

export class RunKey {
  private readonly brand = "run";
  readonly text: string;
  private constructor(text: string) {
    this.text = text;
  }
  static parse(raw: string): Parsed<RunKey> {
    return idPattern.test(raw)
      ? { ok: true, value: new RunKey(raw) }
      : refuse(
          `The Run ID ${JSON.stringify(raw)} is not 3 to 64 lower-case letters, digits or dashes`,
          "Pass a Run ID such as run-2026-001, or leave out --run to start a new Run.",
        );
  }
}

export class ArtifactKey {
  private readonly brand = "artifact";
  readonly text: string;
  private constructor(text: string) {
    this.text = text;
  }
  static parse(raw: string): Parsed<ArtifactKey> {
    return /^art-[a-z0-9][a-z0-9-]{2,63}$/.test(raw)
      ? { ok: true, value: new ArtifactKey(raw) }
      : refuse(
          `The Artifact ID ${JSON.stringify(raw)} is not an ID this tool gives`,
          "Use an Artifact ID that state report lists, such as art-run-2026-001.",
        );
  }
  static forRun(run: RunKey): ArtifactKey {
    return new ArtifactKey(`art-${run.text}`);
  }
}

export class JobKey {
  private readonly brand = "job";
  readonly text: string;
  private constructor(text: string) {
    this.text = text;
  }
  static parse(raw: string): Parsed<JobKey> {
    return /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(raw)
      ? { ok: true, value: new JobKey(raw) }
      : refuse(
          `The Studio returned the Job ID ${JSON.stringify(raw)}, which is not a Job ID`,
          "Run state report, then check the Studio's Jobs by hand.",
        );
  }
}

export type Stage = "preview" | "final";

export function requestKeyFor(owner: string, stage: Stage): string {
  return `${owner}:${stage}`;
}

type JobLimitDecision =
  | { readonly kind: "create" }
  | { readonly kind: "resume" }
  | ({ readonly kind: "refuse" } & Refused);

export function decideJobStart(found: {
  readonly existing: boolean;
  readonly active: number;
  readonly limit: number;
}): JobLimitDecision {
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

export function decidePromote(stage: Stage): Parsed<"final"> {
  switch (stage) {
    case "preview":
      return { ok: true, value: "final" };
    case "final":
      return refuse(
        "The Artifact is already final, and a final Artifact never changes",
        "Publish it with episode publish, or make a new Preview with artifact make.",
      );
    default: {
      const unhandled: never = stage;
      return unhandled;
    }
  }
}

export function decidePublish(stage: Stage): Parsed<"final"> {
  switch (stage) {
    case "final":
      return { ok: true, value: "final" };
    case "preview":
      return refuse(
        "The Artifact is a Preview, and a Preview never reaches a Feed",
        "Promote it first with artifact promote, then publish the final Artifact.",
      );
    default: {
      const unhandled: never = stage;
      return unhandled;
    }
  }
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
