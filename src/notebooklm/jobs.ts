import type { ProgramStart } from "../shared/ports.ts";
import {
  isPinned,
  jobsIn,
  limitEndIn,
  madeIn,
  notebooksIn,
  isLimitAnswer,
  sourcesIn,
} from "./answers.ts";
import type { ListedJob } from "./answers.ts";
import { causeOf, endOf, textOf } from "./nlm.ts";
import type { Nlm } from "./nlm.ts";

export const nlmVersion = "0.20.3";

type NotReady = {
  readonly kind: "not-ready";
  readonly cause: string;
  readonly repair: string;
};

export type NotebookReadiness =
  | { readonly kind: "ready" }
  | { readonly kind: "sign-in"; readonly repair: string }
  | NotReady;

export type NotebookTools = {
  readonly inspect: Nlm;
  readonly writeWith: (start: ProgramStart | undefined) => Nlm;
  readonly signedIn: () => Promise<NotebookReadiness>;
  readonly files: {
    withText<T>(
      name: string,
      text: string,
      use: (path: string) => Promise<T>,
    ): Promise<T>;
    filledBy(
      name: string,
      limitBytes: number,
      fill: (path: string) => Promise<boolean>,
    ): Promise<Uint8Array | undefined>;
  };
  readonly clock: {
    now(): number;
    wait(milliseconds: number, signal: AbortSignal): Promise<void>;
  };
};

type JobType = {
  readonly type: string;
  readonly fileName: string;
  readonly fileLimitBytes: number;
};

type JobRequest = {
  readonly name: string;
  readonly text: string;
  readonly options: readonly string[];
};

type JobStart = {
  readonly signal: AbortSignal;
  readonly start?: ProgramStart | undefined;
};

type Asking = {
  readonly request: JobRequest;
  readonly write: Nlm;
  readonly signal: AbortSignal;
};

type StartedJob =
  | { readonly kind: "running" }
  | { readonly kind: "failed" }
  | { readonly kind: "unclear"; readonly cause: string }
  | { readonly kind: "completed"; readonly file: Uint8Array };

export type JobLook = StartedJob | { readonly kind: "not-started" };

export type JobAnswer =
  | StartedJob
  | Exclude<NotebookReadiness, { readonly kind: "ready" }>
  | { readonly kind: "limit"; readonly until: string | null };

type NotebookJob = ListedJob & { readonly notebook: string };

type ReadySource = {
  readonly ok: true;
  readonly notebook: string;
  readonly id: string;
  readonly isHeld: boolean;
};

type NotReadySource = {
  readonly ok: false;
  readonly cause: string;
  readonly repair?: string;
};

type Seen =
  | { readonly kind: "listed"; readonly jobs: readonly NotebookJob[] }
  | { readonly kind: "none" }
  | { readonly kind: "unread"; readonly cause: string };

type Found = {
  readonly notebooks: readonly string[];
  readonly jobs: readonly NotebookJob[];
};

const readMilliseconds = 60_000;
const writeMilliseconds = 120_000;
const sourceSeconds = 300;
const sourceMilliseconds = (sourceSeconds + 120) * 1000;
const downloadMilliseconds = 300_000;
const pollMilliseconds = 10_000;
const followMilliseconds = 300_000;
const startLooks = 3;
const later =
  "wait a minute, check that this Mac is online, and check the sign-in with agent-content-studio doctor";
const installNlm = `run mise install in the Content Studio folder and put that nlm ${nlmVersion} first on PATH`;
const stopped = {
  ok: false,
  cause: "this command was stopped",
  repair: "check that you still want it",
} as const;

function notReady(cause: string, repair: string = later): NotReady {
  return { kind: "not-ready", cause, repair };
}

export class NotebookJobs {
  private readonly tools: NotebookTools;
  private readonly made: JobType;
  private isReady = false;

  constructor(tools: NotebookTools, made: JobType) {
    this.tools = tools;
    this.made = made;
  }

  async look(name: string): Promise<JobLook> {
    const readiness = await this.readiness();
    switch (readiness.kind) {
      case "ready":
        break;
      case "sign-in":
        throw new Error(
          `NotebookLM needs a new sign-in. To sign in, ${readiness.repair}`,
        );
      case "not-ready":
        throw new Error(`${readiness.cause}. ${readiness.repair}`);
      default: {
        const unhandled: never = readiness;
        return unhandled;
      }
    }
    const { jobs } = await this.find(name);
    return jobs.length === 0
      ? { kind: "not-started" }
      : this.settle(name, jobs);
  }

  async make(
    request: JobRequest,
    { signal, start }: JobStart,
  ): Promise<JobAnswer> {
    const { name } = request;
    const readiness = await this.readiness();
    if (readiness.kind !== "ready") return readiness;
    let found: Found;
    try {
      found = await this.find(name);
    } catch (error) {
      return notReady(textOf(error));
    }
    if (found.jobs.length > 0) return this.follow(name, found.jobs, signal);
    const asking = { request, write: this.tools.writeWith(start), signal };
    const source = await this.sourceFor(asking, found.notebooks[0]);
    if (!source.ok) return notReady(source.cause, source.repair);
    if (source.isHeld) {
      const seen = await this.listedLate(source.notebook, signal);
      if (seen.kind === "listed") return this.follow(name, seen.jobs, signal);
      if (seen.kind === "unread")
        return notReady(
          `the note is already in the Notebook ${name}, and nothing else was asked for: ${seen.cause}`,
        );
    }
    if (signal.aborted)
      return notReady(
        `${stopped.cause}, and the note is already in the Notebook ${name}`,
        stopped.repair,
      );
    return this.start(asking, source);
  }

  private async readiness(): Promise<NotebookReadiness> {
    if (this.isReady) return { kind: "ready" };
    const args = ["--version"];
    const exit = await endOf(this.tools.inspect, args, readMilliseconds);
    if (exit.kind !== "exited" || exit.exitCode !== 0)
      return notReady(
        causeOf(exit, args, readMilliseconds),
        exit.kind === "not-found" ? installNlm : later,
      );
    if (!isPinned(exit.stdout, nlmVersion))
      return notReady(
        `the nlm this tool found is not version ${nlmVersion}, and another version may ask NotebookLM twice`,
        installNlm,
      );
    const signedIn = await this.tools.signedIn();
    this.isReady = signedIn.kind === "ready";
    return signedIn;
  }

  private async read<T>(
    args: readonly string[],
    rowsIn: (stdout: string) => T | undefined,
  ): Promise<T> {
    const exit = await endOf(this.tools.inspect, args, readMilliseconds);
    const rows =
      exit.kind === "exited" && exit.exitCode === 0
        ? rowsIn(exit.stdout)
        : undefined;
    if (rows === undefined)
      throw new Error(causeOf(exit, args, readMilliseconds));
    return rows;
  }

  private async write(
    write: Nlm,
    args: readonly string[],
    key: Parameters<typeof madeIn>[1],
    timeoutMilliseconds: number = writeMilliseconds,
  ): Promise<
    | { readonly ok: true; readonly id: string }
    | { readonly ok: false; readonly cause: string; readonly isLimit: boolean }
  > {
    const exit = await endOf(write, args, timeoutMilliseconds);
    const id =
      exit.kind === "exited" && exit.exitCode === 0
        ? madeIn(exit.stdout, key)
        : undefined;
    return id === undefined
      ? {
          ok: false,
          cause: causeOf(exit, args, timeoutMilliseconds),
          isLimit: exit.kind === "exited" && isLimitAnswer(exit.stdout),
        }
      : { ok: true, id };
  }

  private async jobsOf(notebook: string): Promise<readonly NotebookJob[]> {
    const jobs = await this.read(
      ["studio", "status", notebook, "--json"],
      (stdout) => jobsIn(stdout, this.made.type),
    );
    return jobs.map((job) => ({ ...job, notebook }));
  }

  private async find(name: string): Promise<Found> {
    const listed = await this.read(["notebook", "list", "--json"], notebooksIn);
    const notebooks = listed
      .filter(({ title }) => title === name)
      .map(({ id }) => id);
    const jobs: NotebookJob[] = [];
    for (const notebook of notebooks)
      jobs.push(...(await this.jobsOf(notebook)));
    return { notebooks, jobs };
  }

  private async sourceFor(
    { request: { name, text }, write, signal }: Asking,
    found: string | undefined,
  ): Promise<ReadySource | NotReadySource> {
    if (signal.aborted) return stopped;
    const fileName = `${name}.md`;
    if (found !== undefined) {
      const held = await this.heldSource(found, fileName);
      if (held !== undefined) return held;
    }
    const notebook =
      found === undefined
        ? await this.write(
            write,
            ["notebook", "create", name, "--json"],
            "notebook_id",
          )
        : ({ ok: true, id: found } as const);
    if (!notebook.ok) return notebook;
    if (signal.aborted) return stopped;
    try {
      const source = await this.tools.files.withText(fileName, text, (path) =>
        this.write(
          write,
          [
            "source",
            "add",
            notebook.id,
            "--file",
            path,
            "--wait",
            "--wait-timeout",
            String(sourceSeconds),
            "--json",
          ],
          "source_id",
          sourceMilliseconds,
        ),
      );
      return source.ok
        ? { ok: true, notebook: notebook.id, id: source.id, isHeld: false }
        : {
            ok: false,
            cause: `the note may already be in the Notebook ${name}, and nothing else was asked for: ${source.cause}`,
          };
    } catch (error) {
      return { ok: false, cause: textOf(error) };
    }
  }

  private async heldSource(
    notebook: string,
    fileName: string,
  ): Promise<ReadySource | NotReadySource | undefined> {
    try {
      const sources = await this.read(
        ["source", "list", notebook, "--json"],
        sourcesIn,
      );
      const ours = sources.filter(({ title }) => title === fileName);
      const ready = ours.find(({ state }) => state === "ready");
      if (ready !== undefined)
        return { ok: true, notebook, id: ready.id, isHeld: true };
      return ours.some(({ state }) => state === "reading")
        ? { ok: false, cause: "NotebookLM is still reading the note" }
        : undefined;
    } catch (error) {
      return { ok: false, cause: textOf(error) };
    }
  }

  private async start(
    { request: { name, options }, write, signal }: Asking,
    source: { readonly notebook: string; readonly id: string },
  ): Promise<JobAnswer> {
    const { notebook } = source;
    const started = await this.write(
      write,
      [
        this.made.type,
        "create",
        notebook,
        ...options,
        "--source-ids",
        source.id,
        "--confirm",
        "--json",
      ],
      "artifact_id",
    );
    if (started.ok)
      return this.follow(
        name,
        [{ notebook, id: started.id, state: "running" }],
        signal,
      );
    const listed = await this.listedLate(notebook, signal);
    if (listed.kind === "listed") return this.follow(name, listed.jobs, signal);
    return started.isLimit && listed.kind === "none"
      ? { kind: "limit", until: await this.limitEnd() }
      : {
          kind: "unclear",
          cause: `NotebookLM was asked once, in the Notebook ${name}, and ${listed.kind === "none" ? "it is not listed there yet" : `it cannot say whether it started (${listed.cause})`}: ${started.cause}`,
        };
  }

  private async seen(notebook: string): Promise<Seen> {
    try {
      const jobs = await this.jobsOf(notebook);
      return jobs.length > 0 ? { kind: "listed", jobs } : { kind: "none" };
    } catch (error) {
      return { kind: "unread", cause: textOf(error) };
    }
  }

  private async listedLate(
    notebook: string,
    signal: AbortSignal,
  ): Promise<Seen> {
    let seen = await this.seen(notebook);
    for (
      let look = 2;
      look <= startLooks && seen.kind !== "listed";
      look += 1
    ) {
      await this.tools.clock.wait(pollMilliseconds, signal);
      seen = await this.seen(notebook);
    }
    return seen;
  }

  private async limitEnd(): Promise<string | null> {
    const exit = await endOf(
      this.tools.inspect,
      ["usage", "--json"],
      readMilliseconds,
    );
    return exit.kind === "exited" && exit.exitCode === 0
      ? limitEndIn(exit.stdout)
      : null;
  }

  private async follow(
    name: string,
    jobs: readonly NotebookJob[],
    signal: AbortSignal,
  ): Promise<StartedJob> {
    const { clock } = this.tools;
    const ends = clock.now() + followMilliseconds;
    let latest = jobs;
    while (latest.length === 1 && latest[0]?.state === "running") {
      const [{ id, notebook }] = latest;
      if (signal.aborted || clock.now() >= ends) return { kind: "running" };
      await clock.wait(pollMilliseconds, signal);
      const seen = await this.seen(notebook);
      const job =
        seen.kind === "listed"
          ? seen.jobs.find((each) => each.id === id)
          : undefined;
      if (job !== undefined) latest = [job];
    }
    return this.settle(name, latest);
  }

  private async settle(
    name: string,
    jobs: readonly NotebookJob[],
  ): Promise<StartedJob> {
    const [job, ...others] = jobs;
    if (job === undefined || others.length > 0)
      return {
        kind: "unclear",
        cause: `the Notebook ${name} holds ${String(jobs.length)} of them, and nothing says which one this Run asked for`,
      };
    return job.state === "completed"
      ? this.collect(name, job)
      : { kind: job.state };
  }

  private async collect(name: string, job: NotebookJob): Promise<StartedJob> {
    const { type, fileName, fileLimitBytes } = this.made;
    let cause = "the file was missing, or larger than Content Studio takes";
    const file = await this.tools.files.filledBy(
      fileName,
      fileLimitBytes,
      async (path) => {
        const args = [
          "download",
          type,
          job.notebook,
          "--id",
          job.id,
          "-o",
          path,
          "--no-progress",
        ];
        const exit = await endOf(
          this.tools.inspect,
          args,
          downloadMilliseconds,
        );
        const isDone = exit.kind === "exited" && exit.exitCode === 0;
        if (!isDone) cause = causeOf(exit, args, downloadMilliseconds);
        return isDone;
      },
    );
    return file === undefined
      ? {
          kind: "unclear",
          cause: `it is ready in the Notebook ${name}, and could not be downloaded: ${cause}`,
        }
      : { kind: "completed", file };
  }
}
