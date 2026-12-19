import { JobKey } from "../../../src/artifact/rules.ts";
import type { Job, JobRequest, StudioPort } from "../../../src/shared/ports.ts";
import type { StudioCapabilities } from "./ports.ts";

type Script = {
  readonly concurrentJobLimit?: number;
  readonly pollsToComplete?: number;
  readonly failWith?: string;
  readonly loseCreateReplies?: number;
};

type Held = {
  readonly id: JobKey;
  readonly requestKey: string;
  polls: number;
  readonly request: JobRequest | null;
};

function jobIdOf(serial: number): JobKey {
  const parsed = JobKey.parse(`fake-job-${String(serial)}`);
  if (!parsed.ok) throw new Error(parsed.cause);
  return parsed.value;
}

export class FakeStudio implements StudioPort {
  readonly capabilities: StudioCapabilities;
  readonly created: JobRequest[] = [];
  private readonly jobs = new Map<string, Held>();
  private readonly pollsToComplete: number;
  private readonly failWith: string | undefined;
  private lostReplies: number;
  private serial = 0;

  constructor(script: Script = {}) {
    this.capabilities = {
      studio: "fake-studio",
      concurrentJobLimit: script.concurrentJobLimit ?? 3,
    };
    this.pollsToComplete = script.pollsToComplete ?? 1;
    this.failWith = script.failWith;
    this.lostReplies = script.loseCreateReplies ?? 0;
  }

  runElsewhere(count: number): void {
    for (let index = 0; index < count; index += 1) {
      this.serial += 1;
      const requestKey = `elsewhere-${String(this.serial)}:preview`;
      this.jobs.set(requestKey, {
        id: jobIdOf(this.serial),
        requestKey,
        polls: Number.NEGATIVE_INFINITY,
        request: null,
      });
    }
  }

  private view(held: Held): Job {
    const base = { id: held.id, requestKey: held.requestKey };
    if (held.polls < this.pollsToComplete)
      return { ...base, state: held.polls === 0 ? "queued" : "running" };
    if (this.failWith !== undefined)
      return { ...base, state: "failed", reason: this.failWith };
    return {
      ...base,
      state: "completed",
      audio: new TextEncoder().encode(
        `audio for ${held.request?.sourceName ?? "nothing"} at length ${held.request?.settings.values.find((setting) => setting.name === "length")?.value ?? "none"}`,
      ),
    };
  }

  activeJobs(): Promise<readonly Job[]> {
    return Promise.resolve(
      [...this.jobs.values()]
        .map((held) => this.view(held))
        .filter((job) => job.state === "queued" || job.state === "running"),
    );
  }

  findJob(requestKey: string): Promise<Job | undefined> {
    const held = this.jobs.get(requestKey);
    if (held === undefined) return Promise.resolve(undefined);
    const job = this.view(held);
    held.polls += 1;
    return Promise.resolve(job);
  }

  createJob(request: JobRequest): Promise<Job> {
    this.serial += 1;
    const held: Held = {
      id: jobIdOf(this.serial),
      requestKey: request.requestKey,
      polls: 0,
      request,
    };
    this.jobs.set(request.requestKey, held);
    this.created.push(request);
    if (this.lostReplies > 0) {
      this.lostReplies -= 1;
      return Promise.reject(
        new Error("The Studio took the Job and the reply was lost."),
      );
    }
    return Promise.resolve(this.view(held));
  }
}
