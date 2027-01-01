import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { createPictureBytes } from "../picture-bytes.ts";
import { testFolder } from "../test-folder.ts";
import { notebookStateFrom } from "./notebook-nlm-state.ts";
import type {
  MadeUpJob,
  MadeUpNotebook,
  NotebookScript,
  NotebookState,
} from "./notebook-nlm-state.ts";
import { programOutputs } from "./program-text.ts";
import type { HandMade } from "./program-text.ts";
import { studioSignInOutput } from "./studio-checks.ts";

type JobOutput =
  | "version"
  | "old-version"
  | "notebooks"
  | "notebook-made"
  | "source-added"
  | "sources"
  | "job-started"
  | "jobs"
  | "jobs-none"
  | "limit"
  | "rejected"
  | "no-clear-answer"
  | "signed-out-error"
  | "usage-both"
  | "usage-rolling"
  | "usage-unknown"
  | "usage-left"
  | "not-json";

const outputOf = programOutputs([
  join(import.meta.dir, "../../fixtures/notebooklm/jobs-0.20.3.json"),
]);

export function madeUpJobOutput(name: JobOutput): HandMade {
  return outputOf(name);
}

function wordsIn(line: string): readonly string[] {
  const words: unknown = JSON.parse(line);
  return Array.isArray(words) ? words.map(String) : [];
}

export const madeUpInfographic = createPictureBytes({
  width: 4,
  height: 4,
  colorType: 6,
  bitDepth: 8,
  interlace: 0,
  seed: 7,
});

const scriptAsMade: NotebookScript = {
  signIn: "signed-in",
  version: "version",
  usage: "usage-unknown",
  create: "started",
  notebookCreate: "made",
  sourceAdd: "added",
  studioStatus: "listed",
  download: "whole",
  looksUntilListed: 0,
  looksUntilDone: 0,
  ending: "completed",
};

function printed(args: readonly string[], value: unknown): HandMade {
  return {
    args,
    exitCode: 0,
    stdout: `${JSON.stringify(value, null, 2)}\n`,
    stderr: "",
  };
}

function after(args: readonly string[], flag: string): string {
  return args[args.indexOf(flag) + 1] ?? "";
}

export class FakeNotebookNlm {
  readonly folder: string;

  constructor(
    script: Partial<NotebookScript> = {},
    folder: string = testFolder("notebook-nlm-"),
  ) {
    this.folder = folder;
    if (!existsSync(this.statePath))
      this.save({ script: { ...scriptAsMade, ...script }, notebooks: [] });
  }

  private get statePath(): string {
    return join(this.folder, "state.json");
  }

  private get state(): NotebookState {
    return notebookStateFrom(JSON.parse(readFileSync(this.statePath, "utf8")));
  }

  private save(state: NotebookState): void {
    writeFileSync(this.statePath, JSON.stringify(state));
  }

  private change<T>(use: (state: NotebookState) => T): T {
    const { state } = this;
    const made = use(state);
    this.save(state);
    return made;
  }

  become(script: Partial<NotebookScript>): void {
    const { state } = this;
    this.save({ ...state, script: { ...state.script, ...script } });
  }

  finishReading(): void {
    this.change(({ notebooks }) => {
      for (const { sources } of notebooks)
        for (const source of sources) source.status = 2;
    });
  }

  addNotebook(title: string): void {
    this.change(({ notebooks }) =>
      notebooks.push({
        id: `made-up-notebook-${String(notebooks.length + 1)}`,
        title,
        sources: [],
        jobs: [],
      }),
    );
  }

  get notebooks(): readonly MadeUpNotebook[] {
    return this.state.notebooks;
  }

  get jobs(): readonly MadeUpJob[] {
    return this.notebooks.flatMap(({ jobs }) => jobs);
  }

  get calls(): readonly (readonly string[])[] {
    const path = join(this.folder, "calls");
    return existsSync(path)
      ? readFileSync(path, "utf8").trim().split("\n").map(wordsIn)
      : [];
  }

  countOf(...start: readonly string[]): number {
    return this.calls.filter((call) =>
      start.every((word, index) => call[index] === word),
    ).length;
  }

  answer(args: readonly string[]): HandMade {
    appendFileSync(join(this.folder, "calls"), `${JSON.stringify(args)}\n`);
    return this.change((state) => this.answerFrom(state, args));
  }

  private answerFrom(
    { script, notebooks }: NotebookState,
    args: readonly string[],
  ): HandMade {
    const [group = "", verb = "", id = ""] = args;
    const notebook = notebooks.find((each) => each.id === id);
    const answers: Readonly<Record<string, () => HandMade>> = {
      "--version": () => outputOf(script.version),
      "login --check": () => studioSignInOutput(script.signIn),
      "usage --json": () => outputOf(script.usage),
      "notebook list": () =>
        script.signIn === "signed-in"
          ? printed(
              args,
              notebooks.map((each) => ({ id: each.id, title: each.title })),
            )
          : outputOf("signed-out-error"),
      "notebook create": () => this.createNotebook(script, notebooks, args),
      "source add": () => this.addSource(script, notebook, args),
      "source list": () => printed(args, notebook?.sources ?? []),
      "studio status": () =>
        script.studioStatus === "unreadable"
          ? outputOf("not-json")
          : printed(args, this.listed(notebook?.jobs ?? [])),
      "infographic create": () => this.create(script, notebook, args),
      "report create": () => this.create(script, notebook, args),
      "download infographic": () => this.download(script, notebook, args),
      "download report": () => this.download(script, notebook, args),
    };
    const answer = answers[`${group} ${verb}`.trim()];
    if (answer === undefined)
      throw new Error(`The fake nlm has no answer for ${args.join(" ")}.`);
    return answer();
  }

  private createNotebook(
    script: NotebookScript,
    notebooks: MadeUpNotebook[],
    args: readonly string[],
  ): HandMade {
    const id = `made-up-notebook-${String(notebooks.length + 1)}`;
    const title = args[2] ?? "";
    notebooks.push({ id, title, sources: [], jobs: [] });
    return script.notebookCreate === "lost-answer"
      ? { args, exitCode: null, stdout: "", stderr: "" }
      : printed(args, { notebook_id: id, title });
  }

  private addSource(
    script: NotebookScript,
    notebook: MadeUpNotebook | undefined,
    args: readonly string[],
  ): HandMade {
    if (script.sourceAdd === "failed" || notebook === undefined)
      return outputOf("not-json");
    const path = after(args, "--file");
    const id = `NotARealSource-0000000000000000-${String(notebook.sources.length + 1)}`;
    notebook.sources.push({
      id,
      title: basename(path),
      text: readFileSync(path, "utf8"),
      status: script.sourceAdd === "slow" || !args.includes("--wait") ? 1 : 2,
    });
    return script.sourceAdd === "slow"
      ? { args, exitCode: null, stdout: "", stderr: "" }
      : printed(args, { source_type: "file", source_id: id });
  }

  private listed(jobs: readonly MadeUpJob[]): readonly unknown[] {
    return jobs.flatMap((job) => {
      if (job.looksUntilListed > 0) {
        job.looksUntilListed -= 1;
        return [];
      }
      const status = job.looksUntilDone > 0 ? "in_progress" : job.ending;
      job.looksUntilDone = Math.max(0, job.looksUntilDone - 1);
      return [{ id: job.id, artifact_id: job.id, type: job.type, status }];
    });
  }

  private create(
    script: NotebookScript,
    notebook: MadeUpNotebook | undefined,
    args: readonly string[],
  ): HandMade {
    if (script.create === "limit" || script.create === "rejected")
      return outputOf(script.create);
    const source = notebook?.sources.find(
      ({ id }) => id === after(args, "--source-ids"),
    );
    if (source?.status !== 2) return outputOf("rejected");
    const id = `NotARealJob-0000000000000000-${String((notebook?.jobs.length ?? 0) + 1)}`;
    notebook?.jobs.push({
      id,
      type: args[0] ?? "",
      args,
      looksUntilListed: script.looksUntilListed,
      looksUntilDone: script.looksUntilDone,
      ending: script.ending,
    });
    switch (script.create) {
      case "limit-and-started":
        return outputOf("limit");
      case "no-clear-answer":
        return outputOf("no-clear-answer");
      case "lost-answer":
        return { args, exitCode: null, stdout: "", stderr: "" };
      case "started":
        return printed(args, { artifact_id: id, status: "in_progress" });
      default: {
        const unhandled: never = script.create;
        return unhandled;
      }
    }
  }

  private download(
    script: NotebookScript,
    notebook: MadeUpNotebook | undefined,
    args: readonly string[],
  ): HandMade {
    const isListed = notebook?.jobs.some(
      ({ id }) => id === after(args, "--id"),
    );
    if (script.download === "failed" || isListed !== true)
      return {
        args,
        exitCode: 1,
        stdout: "",
        stderr: "Error: made-up failure\n",
      };
    if (script.download !== "missing")
      writeFileSync(
        after(args, "-o"),
        script.download === "whole"
          ? madeUpInfographic
          : madeUpInfographic.slice(0, -20),
      );
    return { args, exitCode: 0, stdout: "Downloaded\n", stderr: "" };
  }
}

export function notebookNlmProgram(script: Partial<NotebookScript> = {}) {
  const fake = new FakeNotebookNlm(script);
  const path = join(fake.folder, "nlm");
  writeFileSync(
    path,
    `#!/bin/sh\nexec "${process.execPath}" "${import.meta.path}" "${fake.folder}" "$@"\n`,
    { mode: 0o755 },
  );
  return { fake, path };
}

if (import.meta.main) {
  const [folder = "", ...args] = process.argv.slice(2);
  const { exitCode, stdout, stderr } = new FakeNotebookNlm({}, folder).answer(
    args,
  );
  process.stdout.write(stdout);
  process.stderr.write(stderr);
  process.exitCode = exitCode ?? 1;
}
