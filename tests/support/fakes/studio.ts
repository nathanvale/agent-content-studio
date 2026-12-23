import { JobKey } from "../../../src/artifact/rules.ts";
import type { JobRequest, StudioPort } from "../../../src/shared/ports.ts";
import type { CheckReport } from "../../../src/doctor/rules.ts";
import { studioChecks } from "../../../src/studio/rules.ts";
import type { Job } from "../../../src/studio/rules.ts";
import type { StudioCapabilities } from "./ports.ts";

type Script = {
  readonly concurrentJobLimit?: number;
  readonly ticksToComplete?: number;
  readonly failWith?: string;
  readonly loseCreateReplies?: number;
  readonly rateLimitCreates?: number;
};

type Held = {
  key: JobKey;
  readonly requestKey: string;
  ticks: number;
  readonly request: JobRequest | null;
};

function jobKeyOf(serial: number): JobKey {
  const parsed = JobKey.parse(`fake-job-${String(serial)}`);
  if (!parsed.ok) throw new Error(parsed.cause);
  return parsed.value;
}

export class FakeStudio implements StudioPort {
  readonly capabilities: StudioCapabilities;
  readonly calls: string[] = [];
  readonly created: JobRequest[] = [];
  private readonly jobs = new Map<string, Held>();
  private readonly ticksToComplete: number;
  failWith: string | undefined;
  loseCreateReplies: number;
  rateLimitCreates: number;
  listing: "listed" | "unlisted" = "listed";
  onTick: (() => void) | undefined;
  findsBeforeUnlisting: number | undefined;
  findError: { finds: number; readonly text: string } | undefined;
  private createGate:
    | { readonly reached: () => void; readonly released: Promise<void> }
    | undefined;
  private serial = 0;

  constructor(script: Script = {}) {
    this.capabilities = {
      studio: "fake-studio",
      concurrentJobLimit: script.concurrentJobLimit ?? 3,
    };
    this.ticksToComplete = script.ticksToComplete ?? 1;
    this.failWith = script.failWith;
    this.loseCreateReplies = script.loseCreateReplies ?? 0;
    this.rateLimitCreates = script.rateLimitCreates ?? 0;
    this.createGate = undefined;
  }

  holdNextCreate(): {
    readonly reached: Promise<void>;
    readonly release: () => void;
  } {
    let reached = () => {};
    let release = () => {};
    const reachedEvent = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.createGate = { reached, released };
    return { reached: reachedEvent, release };
  }

  checks(
    report: CheckReport = {
      status: "pass",
      cause: "fake studio.signed-in",
      repair: null,
    },
  ) {
    return studioChecks(() => Promise.resolve(report));
  }

  tick(): void {
    for (const held of this.jobs.values()) held.ticks += 1;
    this.onTick?.();
  }

  holdJobs(): void {
    for (const held of this.jobs.values()) held.ticks = 0;
  }

  giveEveryJobAnotherKey(): void {
    for (const held of this.jobs.values()) {
      this.serial += 1;
      held.key = jobKeyOf(this.serial);
    }
  }

  runElsewhere(count: number): void {
    for (let index = 0; index < count; index += 1) {
      this.serial += 1;
      const requestKey = `elsewhere-${String(this.serial)}:preview`;
      this.jobs.set(requestKey, {
        key: jobKeyOf(this.serial),
        requestKey,
        ticks: Number.NEGATIVE_INFINITY,
        request: null,
      });
    }
  }

  private view(held: Held): Job {
    const base = { key: held.key, requestKey: held.requestKey };
    if (held.ticks < this.ticksToComplete)
      return { ...base, state: held.ticks <= 0 ? "queued" : "running" };
    if (this.failWith !== undefined)
      return { ...base, state: "failed", reason: this.failWith };
    return {
      ...base,
      state: "completed",
      audio: new TextEncoder().encode(
        `audio for ${held.request?.sourceName ?? "nothing"} at length ${held.request?.settings["length"] ?? "none"}`,
      ),
    };
  }

  activeJobs(): Promise<readonly Job[]> {
    this.calls.push("activeJobs");
    return Promise.resolve(
      (this.listing === "listed" ? [...this.jobs.values()] : [])
        .map((held) => this.view(held))
        .filter((job) => job.state === "queued" || job.state === "running"),
    );
  }

  findJob(requestKey: string): Promise<Job | undefined> {
    this.calls.push(`findJob ${requestKey}`);
    if (this.findError !== undefined) {
      if (this.findError.finds === 0)
        return Promise.reject(new Error(this.findError.text));
      this.findError.finds -= 1;
    }
    if (this.findsBeforeUnlisting !== undefined) {
      if (this.findsBeforeUnlisting === 0) this.listing = "unlisted";
      else this.findsBeforeUnlisting -= 1;
    }
    const held =
      this.listing === "listed" ? this.jobs.get(requestKey) : undefined;
    return Promise.resolve(held === undefined ? undefined : this.view(held));
  }

  async createJob(request: JobRequest): Promise<Job> {
    this.calls.push(`createJob ${request.requestKey}`);
    const gate = this.createGate;
    this.createGate = undefined;
    if (gate !== undefined) {
      gate.reached();
      await gate.released;
    }
    if (this.rateLimitCreates > 0) {
      this.rateLimitCreates -= 1;
      throw new Error("The Studio is rate limited.");
    }
    this.serial += 1;
    const held: Held = {
      key: jobKeyOf(this.serial),
      requestKey: request.requestKey,
      ticks: 0,
      request,
    };
    this.jobs.set(request.requestKey, held);
    this.created.push(request);
    if (this.loseCreateReplies > 0) {
      this.loseCreateReplies -= 1;
      throw new Error("The Studio took the Job and the reply was lost.");
    }
    return this.view(held);
  }
}
