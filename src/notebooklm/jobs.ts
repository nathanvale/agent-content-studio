import type { FoundProgramExit } from "../doctor/rules.ts";
import { unknownCause } from "../doctor/rules.ts";
import type { ProgramStart } from "../shared/ports.ts";
import {
  errorIn,
  isPinned,
  jobsIn,
  limitEndIn,
  madeIn,
  notebooksIn,
  isLimitAnswer,
  sourcesIn,
} from "./answers.ts";
import type { ListedJob } from "./answers.ts";

export const nlmVersion = "0.20.3";

type Nlm = (
  args: readonly string[],
  timeoutMilliseconds: number,
) => Promise<FoundProgramExit>;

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

function causeOf(
  exit: FoundProgramExit,
  args: readonly string[],
  timeoutMilliseconds: number,
): string {
  const command = `nlm ${args.slice(0, 2).join(" ")}`;
  if (exit.kind === "not-found") return "nlm is not on PATH";
  if (exit.kind !== "exited")
    return unknownCause(exit, {
      program: "nlm",
      command,
      reader: "Content Studio",
      timeLimit: `${String(timeoutMilliseconds / 1000)}-second time limit`,
    });
  const said = errorIn(exit.stdout);
  return said === undefined
    ? `${command} exited ${String(exit.exitCode)} with no answer Content Studio can read`
    : `${command} said: ${said}`;
}

function textOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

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
    if (!source.ok) return notReady(source.cause);
    if (signal.aborted)
      return notReady(
        "this command was stopped",
        "check that you still want the picture",
      );
    return this.start(asking, source);
  }

  private async readiness(): Promise<NotebookReadiness> {
    if (this.isReady) return { kind: "ready" };
    const args = ["--version"];
    const exit = await this.tools.inspect(args, readMilliseconds);
    if (exit.kind !== "exited" || exit.exitCode !== 0)
      return notReady(causeOf(exit, args, readMilliseconds));
    if (!isPinned(exit.stdout, nlmVersion))
      return notReady(
        `the nlm on PATH is not version ${nlmVersion}, and another version may ask NotebookLM twice`,
        `run mise install in the Content Studio folder and put that nlm ${nlmVersion} first on PATH`,
      );
    const signedIn = await this.tools.signedIn();
    this.isReady = signedIn.kind === "ready";
    return signedIn;
  }

  private async read<T>(
    args: readonly string[],
    rowsIn: (stdout: string) => T | undefined,
  ): Promise<T> {
    const exit = await this.tools.inspect(args, readMilliseconds);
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
    let exit: FoundProgramExit;
    try {
      exit = await write(args, timeoutMilliseconds);
    } catch (error) {
      return { ok: false, cause: textOf(error), isLimit: false };
    }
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
    { request: { name, text }, write }: Asking,
    found: string | undefined,
  ): Promise<
    | { readonly ok: true; readonly notebook: string; readonly id: string }
    | { readonly ok: false; readonly cause: string }
  > {
    const fileName = `${name}.md`;
    if (found !== undefined) {
      try {
        const sources = await this.read(
          ["source", "list", found, "--json"],
          sourcesIn,
        );
        const ready = sources.find(
          ({ title, isReady }) => title === fileName && isReady,
        );
        if (ready !== undefined)
          return { ok: true, notebook: found, id: ready.id };
      } catch (error) {
        return { ok: false, cause: textOf(error) };
      }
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
      ? { ok: true, notebook: notebook.id, id: source.id }
      : source;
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
    const exit = await this.tools.inspect(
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
        const exit = await this.tools.inspect(args, downloadMilliseconds);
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
