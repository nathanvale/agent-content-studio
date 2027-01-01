import { expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NotebookJobs } from "../src/notebooklm/jobs.ts";
import type {
  JobAnswer,
  JobLook,
  NotebookTools,
} from "../src/notebooklm/jobs.ts";
import {
  FakeNotebookNlm,
  madeUpInfographic,
} from "./support/fakes/notebook-nlm.ts";
import { programExitOf } from "./support/fakes/program-text.ts";
import { madeUpClock } from "./support/notebook-studio.ts";
import { testFolder } from "./support/test-folder.ts";

const name = "Content Studio made-up-run";
const request = { name, text: "# Tides\n", options: ["--format", "short"] };

function jobsOver(
  fake: FakeNotebookNlm,
  tools: Partial<NotebookTools> = {},
): NotebookJobs {
  const answer = (args: readonly string[]) =>
    Promise.resolve(programExitOf(fake.answer(args)));
  return new NotebookJobs(
    {
      inspect: answer,
      writeWith: () => answer,
      signedIn: () => Promise.resolve({ kind: "ready" }),
      files: {
        withText: (file, text, use) => {
          const path = join(testFolder("notebook-jobs-"), file);
          writeFileSync(path, text);
          return use(path);
        },
        filledBy: async (file, _limit, fill) => {
          const path = join(testFolder("notebook-jobs-"), file);
          return (await fill(path)) && existsSync(path)
            ? new Uint8Array(readFileSync(path))
            : undefined;
        },
      },
      clock: madeUpClock(),
      ...tools,
    },
    { type: "report", fileName: "report.bin", fileLimitBytes: 1000 },
  );
}

function causeIn(kind: JobAnswer["kind"], answer: JobAnswer | JobLook): string {
  if (answer.kind !== kind || !("cause" in answer))
    throw new Error(`Got ${answer.kind}.`);
  return answer.cause;
}

function failureOf(look: Promise<unknown>): Promise<string> {
  return look.then(() => "no failure", String);
}

const signal = new AbortController().signal;
const make = (fake: FakeNotebookNlm, tools?: Partial<NotebookTools>) =>
  jobsOver(fake, tools).make(request, { signal });

test("one Job of any type is started once, on the whole text, in a Notebook with the given name", async () => {
  const fake = new FakeNotebookNlm({ looksUntilDone: 2 });
  expect(await make(fake)).toEqual({
    kind: "completed",
    file: new Uint8Array(madeUpInfographic),
  });
  expect(fake.notebooks).toMatchObject([
    { title: name, sources: [{ title: `${name}.md`, text: request.text }] },
  ]);
  expect(fake.jobs.map(({ args }) => args)).toEqual([
    [
      "report",
      "create",
      "made-up-notebook-1",
      "--format",
      "short",
      "--source-ids",
      "NotARealSource-0000000000000000-1",
      "--confirm",
      "--json",
    ],
  ]);
});

test("a Job that is already there is followed and never started again", async () => {
  const fake = new FakeNotebookNlm();
  await make(fake);
  expect((await make(fake)).kind).toBe("completed");
  expect(fake.jobs).toHaveLength(1);
  expect(fake.countOf("source", "add")).toBe(1);
});

test("a Job whose answer was lost is found by the Notebook's name, even when it is listed late", async () => {
  const fake = new FakeNotebookNlm({
    create: "lost-answer",
    looksUntilListed: 2,
  });
  expect((await make(fake)).kind).toBe("completed");
  expect(fake.jobs).toHaveLength(1);
});

test("a Job that is not listed after three looks is unclear, and a later look finds it", async () => {
  const fake = new FakeNotebookNlm({
    create: "no-clear-answer",
    looksUntilListed: 3,
  });
  expect(causeIn("unclear", await make(fake))).toContain(
    "not listed there yet",
  );
  expect((await jobsOver(fake).look(name)).kind).toBe("completed");
});

test("a rejection without a clear limit is unclear, never a limit", async () => {
  expect(await make(new FakeNotebookNlm({ create: "rejected" }))).toMatchObject(
    { kind: "unclear" },
  );
});

test.each([
  ["usage-both", "2027-01-05T03:00:00.000Z"],
  ["usage-unknown", null],
] as const)(
  "a clear limit with no Job listed is a limit (%s), and the next try uses the same Notebook and Source",
  async (usage, until) => {
    const fake = new FakeNotebookNlm({ create: "limit", usage });
    expect(await make(fake)).toEqual({ kind: "limit", until });
    expect(await jobsOver(fake).look(name)).toEqual({ kind: "not-started" });
    fake.become({ create: "started" });
    expect((await make(fake)).kind).toBe("completed");
    expect(fake.countOf("notebook", "create")).toBe(1);
    expect(fake.countOf("source", "add")).toBe(1);
  },
);

test("a limit is not believed when a Job is listed, or when the list cannot be read", async () => {
  const listed = new FakeNotebookNlm({ create: "limit-and-started" });
  expect((await make(listed)).kind).toBe("completed");
  const unreadable = new FakeNotebookNlm({
    create: "limit",
    studioStatus: "unreadable",
  });
  expect(causeIn("unclear", await make(unreadable))).toContain(
    "cannot say whether it started",
  );
});

test("two Jobs under one name are unclear, and neither is taken", async () => {
  const fake = new FakeNotebookNlm();
  await make(fake);
  const [notebook] = fake.notebooks;
  fake.answer([
    "report",
    "create",
    notebook?.id ?? "",
    "--source-ids",
    "NotARealSource-0000000000000000-1",
  ]);
  expect(causeIn("unclear", await jobsOver(fake).look(name))).toContain(
    "holds 2 of them",
  );
  expect(fake.countOf("download")).toBe(1);
});

test("a failed Job says so, and a Job that takes too long is still running", async () => {
  expect(await make(new FakeNotebookNlm({ ending: "failed" }))).toEqual({
    kind: "failed",
  });
  expect(await make(new FakeNotebookNlm({ looksUntilDone: 1000 }))).toEqual({
    kind: "running",
  });
});

test.each(["failed", "missing"] as const)(
  "a %s download is unclear, and a later look downloads it",
  async (download) => {
    const fake = new FakeNotebookNlm({ download });
    expect(causeIn("unclear", await make(fake))).toContain(
      download === "failed"
        ? "could not be downloaded: nlm download report said: Error: made-up failure"
        : "the file was missing",
    );
    fake.become({ download: "whole" });
    expect((await jobsOver(fake).look(name)).kind).toBe("completed");
  },
);

test.each([
  [{ version: "old-version" }, "not version 0.20.3"],
  [{ studioStatus: "unreadable" }, "nlm studio status said: Error: Profile"],
  [{ sourceAdd: "failed" }, "nlm source add said: Error: Profile"],
  [{ notebookCreate: "lost-answer" }, "nlm notebook create did not finish"],
] as const)(
  "with %o no Job is started, and the cause is said",
  async (script, cause) => {
    const fake = new FakeNotebookNlm(script);
    if ("studioStatus" in script) fake.addNotebook(name);
    expect(causeIn("not-ready", await make(fake))).toContain(cause);
    expect(fake.jobs).toEqual([]);
  },
);

test("a Notebook whose answer was lost is used on the next try, not made again", async () => {
  const fake = new FakeNotebookNlm({ notebookCreate: "lost-answer" });
  await make(fake);
  expect((await make(fake)).kind).toBe("completed");
  expect(fake.notebooks).toHaveLength(1);
});

test("a stopped command starts no Job and creates no Notebook or Source", async () => {
  const fake = new FakeNotebookNlm();
  const answer = await jobsOver(fake).make(request, {
    signal: AbortSignal.abort(),
  });
  expect(answer.kind).toBe("not-ready");
  expect(fake.countOf("notebook", "create")).toBe(0);
  expect(fake.countOf("source", "add")).toBe(0);
  expect(fake.jobs).toEqual([]);
});

test("a command stopped while listing Notebooks creates no Notebook and adds no Source", async () => {
  const fake = new FakeNotebookNlm();
  const controller = new AbortController();
  const inspect = (args: readonly string[]) => {
    if (args[0] === "notebook" && args[1] === "list") controller.abort();
    return Promise.resolve(programExitOf(fake.answer(args)));
  };
  const answer = await jobsOver(fake, { inspect }).make(request, {
    signal: controller.signal,
  });
  expect(answer).toEqual({
    kind: "not-ready",
    cause: "this command was stopped",
    repair: "check that you still want it",
  });
  expect(fake.countOf("notebook", "create")).toBe(0);
  expect(fake.countOf("source", "add")).toBe(0);
  expect(fake.jobs).toEqual([]);
});

const stepsBeforeTheUpload = [
  "--version",
  "sign-in",
  "notebook list",
  "notebook create",
  "studio status",
  "source list",
];

test.each(stepsBeforeTheUpload)(
  "a command stopped during %s uploads no note, and the same command then starts one Job",
  async (step) => {
    const fake = new FakeNotebookNlm({ sourceAdd: "failed" });
    if (step === "studio status" || step === "source list") await make(fake);
    const uploadsBefore = fake.countOf("source", "add");
    fake.become({ sourceAdd: "added" });
    const controller = new AbortController();
    const reached: string[] = [];
    const reach = (name: string) => {
      reached.push(name);
      if (name === step) controller.abort();
    };
    const nlm = (args: readonly string[]) => {
      reach(args[0] === "--version" ? "--version" : args.slice(0, 2).join(" "));
      return Promise.resolve(programExitOf(fake.answer(args)));
    };
    const stopped = await jobsOver(fake, {
      inspect: nlm,
      writeWith: () => nlm,
      signedIn: () => {
        reach("sign-in");
        return Promise.resolve({ kind: "ready" });
      },
    }).make(request, { signal: controller.signal });
    expect(reached).toContain(step);
    expect(stopped).toEqual({
      kind: "not-ready",
      cause: "this command was stopped",
      repair: "check that you still want it",
    });
    expect(fake.countOf("source", "add")).toBe(uploadsBefore);
    await make(fake);
    expect(fake.notebooks).toHaveLength(1);
    expect(fake.jobs).toHaveLength(1);
  },
);

test("a not-ready answer after the note is in the Notebook says so", async () => {
  const stoppedFake = new FakeNotebookNlm();
  const controller = new AbortController();
  const write = (args: readonly string[]) => {
    if (args[0] === "source" && args[1] === "add") controller.abort();
    return Promise.resolve(programExitOf(stoppedFake.answer(args)));
  };
  const stopped = await jobsOver(stoppedFake, {
    writeWith: () => write,
  }).make(request, { signal: controller.signal });
  expect(causeIn("not-ready", stopped)).toContain(
    `the note is already in the Notebook ${name}`,
  );
  expect(stoppedFake.jobs).toEqual([]);

  const unreadFake = new FakeNotebookNlm({ create: "limit" });
  await make(unreadFake);
  const inspect = (args: readonly string[]) => {
    if (args[0] === "source") unreadFake.become({ studioStatus: "unreadable" });
    return Promise.resolve(programExitOf(unreadFake.answer(args)));
  };
  const unread = await make(unreadFake, { inspect });
  expect(causeIn("not-ready", unread)).toContain(
    `the note is already in the Notebook ${name}`,
  );
  expect(unreadFake.countOf("report", "create")).toBe(1);
});

test("a look says it cannot tell, and never that nothing was started, when NotebookLM cannot be asked", async () => {
  const fake = new FakeNotebookNlm();
  await make(fake);
  expect(
    await failureOf(
      jobsOver(fake, {
        signedIn: () => Promise.resolve({ kind: "sign-in", repair: "sign in" }),
      }).look(name),
    ),
  ).toContain("needs a new sign-in");
  fake.become({ version: "old-version" });
  expect(await failureOf(jobsOver(fake).look(name))).toContain("not version");
  fake.become({ version: "version", studioStatus: "unreadable" });
  expect(await failureOf(jobsOver(fake).look(name))).toContain(
    "nlm studio status",
  );
});

test("nlm that is missing, or that cannot be started, is said without starting a Job", async () => {
  const fake = new FakeNotebookNlm();
  expect(
    await make(fake, { inspect: () => Promise.resolve({ kind: "not-found" }) }),
  ).toMatchObject({ kind: "not-ready", cause: "nlm is not on PATH" });
  expect(
    await make(fake, {
      writeWith: () => () => Promise.reject(new Error("made-up refusal")),
    }),
  ).toMatchObject({ kind: "not-ready", cause: "made-up refusal" });
  expect(fake.jobs).toEqual([]);
});

test("a note that NotebookLM is still reading is waited for, never added again", async () => {
  const fake = new FakeNotebookNlm({ sourceAdd: "slow" });
  expect(causeIn("not-ready", await make(fake))).toContain(
    "the note may already be in the Notebook",
  );
  expect(causeIn("not-ready", await make(fake))).toBe(
    "NotebookLM is still reading the note",
  );
  fake.finishReading();
  expect((await make(fake)).kind).toBe("completed");
  expect(fake.countOf("source", "add")).toBe(1);
});

test("a Job that started behind a limit and is listed late is found on the next try, not started again", async () => {
  const fake = new FakeNotebookNlm({
    create: "limit-and-started",
    looksUntilListed: 6,
  });
  expect((await make(fake)).kind).toBe("limit");
  expect((await make(fake)).kind).toBe("completed");
  expect(fake.jobs).toHaveLength(1);
});

test("a next try that cannot read the list starts nothing", async () => {
  const fake = new FakeNotebookNlm({ create: "limit" });
  await make(fake);
  const answer = (args: readonly string[]) => {
    if (args[0] === "source") fake.become({ studioStatus: "unreadable" });
    return Promise.resolve(programExitOf(fake.answer(args)));
  };
  expect(causeIn("not-ready", await make(fake, { inspect: answer }))).toContain(
    "nlm studio status",
  );
  expect(fake.countOf("report", "create")).toBe(1);
});

test("a temporary folder that cannot be written, or a program that cannot start, is said and starts no Job", async () => {
  const fake = new FakeNotebookNlm();
  const full = () => Promise.reject(new Error("made-up full disk"));
  expect(
    causeIn(
      "not-ready",
      await make(fake, { files: { withText: full, filledBy: full } }),
    ),
  ).toBe("made-up full disk");
  expect(causeIn("not-ready", await make(fake, { inspect: full }))).toBe(
    "made-up full disk",
  );
  expect(fake.jobs).toEqual([]);
});

test("missing nlm asks for install and PATH, while other readiness failures keep the wait repair", async () => {
  const fake = new FakeNotebookNlm();
  expect(
    await make(fake, { inspect: () => Promise.resolve({ kind: "not-found" }) }),
  ).toEqual({
    kind: "not-ready",
    cause: "nlm is not on PATH",
    repair:
      "run mise install in the Content Studio folder and put that nlm 0.20.3 first on PATH",
  });
  const other = await make(fake, {
    inspect: () =>
      Promise.resolve({
        kind: "exited",
        exitCode: 1,
        stdout: "",
        stderr: "",
      }),
  });
  expect(other.kind).toBe("not-ready");
  if (other.kind === "not-ready")
    expect(other.repair).toContain("wait a minute");
});

test("a limit stays a limit when its end cannot be asked for", async () => {
  const fake = new FakeNotebookNlm({ create: "limit" });
  const answer = (args: readonly string[]) =>
    args[0] === "usage"
      ? Promise.reject(new Error("made-up refusal"))
      : Promise.resolve(programExitOf(fake.answer(args)));
  expect(await make(fake, { inspect: answer })).toEqual({
    kind: "limit",
    until: null,
  });
});
