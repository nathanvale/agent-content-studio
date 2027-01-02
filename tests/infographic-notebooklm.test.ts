import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ArtifactKey, RunKey } from "../src/artifact/rules.ts";
import { Catalogue } from "../src/catalogue/catalogue.ts";
import type { NoteRequest } from "../src/infographic/rules.ts";
import type { InfographicAnswer } from "../src/shared/ports.ts";
import { infographicStudioContract } from "./support/contracts/infographic-studio.ts";
import { FakeOutlineInfographicStudio } from "./support/fakes/infographic-studio.ts";
import {
  FakeNotebookNlm,
  madeUpInfographic,
  notebookNlmProgram,
} from "./support/fakes/notebook-nlm.ts";
import {
  madeUpClock,
  notebookAdapter,
  notebookStudio,
  startsIn,
} from "./support/notebook-studio.ts";
import { foundAt, notInstalled } from "./support/program-ready.ts";
import { skeleton } from "./support/skeleton.ts";
import { notebookInfographicStudioFor } from "../src/commands/infographic-studio-wiring.ts";

setDefaultTimeout(60_000);

infographicStudioContract({
  adapter: "NotebookLM over a made-up nlm, with no recorded output",
  findsLostPictures: true,
  takes: "note",
  make: () => notebookStudio(new FakeNotebookNlm()),
});

const noteText = "# Tides\n\nLow tide shows the rock pools.\n";
const keyMessage = "Low tide is the best time to look for crabs.";
const plainRequest: NoteRequest = {
  shape: "tall",
  detail: "standard",
  style: null,
  source: { name: "tides.md", text: noteText },
  keyMessage,
  focus: null,
};
function runKeyOf(text: string): RunKey {
  const parsed = RunKey.parse(text);
  if (!parsed.ok) throw new Error(parsed.cause);
  return parsed.value;
}

const run = runKeyOf("made-up-run");
const { signal } = new AbortController();
const yes = { sha256: "0".repeat(64), planText: "{}" };

const wholeFocus = [
  `Get this one message across above all else: ${keyMessage}`,
  "Show 1 to 3 takeaways. Give each one fewer than 15 words and a picture that matches it.",
  "Lay it out with a clear reading direction, white space and strong contrast.",
].join("\n");

function createArgs(fake: FakeNotebookNlm): readonly string[] {
  return fake.jobs[0]?.args ?? [];
}

describe("what reaches NotebookLM", () => {
  test("the whole focus text, the shape and the detail, and no style when none was named", async () => {
    const fake = new FakeNotebookNlm();
    await notebookStudio(fake).draw(run, plainRequest, yes, signal);
    expect(createArgs(fake)).toEqual([
      "infographic",
      "create",
      "made-up-notebook-1",
      "--orientation",
      "portrait",
      "--detail",
      "standard",
      `--focus=${wholeFocus}`,
      "--source-ids",
      "NotARealSource-0000000000000000-1",
      "--confirm",
      "--json",
    ]);
  });

  test("the person's own focus last, word for word, with a wide shape and a named style", async () => {
    const fake = new FakeNotebookNlm();
    const focus = "--style=clay the café's 蟹";
    await notebookStudio(fake).draw(
      run,
      {
        ...plainRequest,
        focus,
        shape: "wide",
        detail: "concise",
        style: "sketch-note",
      },
      yes,
      signal,
    );
    expect(createArgs(fake).slice(3, -4)).toEqual([
      "--orientation",
      "landscape",
      "--detail",
      "concise",
      "--style",
      "sketch_note",
      `--focus=${wholeFocus}\nFocus on: ${focus}`,
    ]);
  });

  test("the whole note, under the Run's name and never the note's own name", async () => {
    const fake = new FakeNotebookNlm();
    await notebookStudio(fake).draw(run, plainRequest, yes, signal);
    expect(fake.notebooks).toMatchObject([
      {
        title: "Content Studio made-up-run",
        sources: [{ title: "Content Studio made-up-run.md", text: noteText }],
      },
    ]);
    expect(JSON.stringify(fake.calls)).not.toContain("tides.md");
    expect(JSON.stringify(fake.calls)).not.toContain("rock pools");
  });

  test("the note's temporary copy is gone afterwards", async () => {
    const fake = new FakeNotebookNlm();
    await notebookStudio(fake).draw(run, plainRequest, yes, signal);
    const add = fake.calls.find(([group]) => group === "source") ?? [];
    const path = add[add.indexOf("--file") + 1] ?? "";
    expect(path).not.toBe("");
    expect(existsSync(dirname(path))).toBe(false);
  });
});

describe("the Plan", () => {
  const port = notebookStudio(new FakeNotebookNlm());
  const plan = (request: NoteRequest) => port.plan(request);
  const refusalIn = (request: NoteRequest) => {
    const refused = plan(request);
    return refused.kind === "refused"
      ? `${refused.cause}. ${refused.repair}`
      : refused.kind;
  };
  const words = (count: number) => "a ".repeat(count);
  const withText = (text: string) =>
    plan({ ...plainRequest, source: { name: "tides.md", text } });

  test("says what NotebookLM gets, that it is free, what stays there and where to delete it", () => {
    expect(plan(plainRequest)).toEqual({
      kind: "planned",
      gets: "the whole note, the key message, the focus if you gave one, and requests about the takeaways and layout",
      usCents: null,
      copies: [
        {
          what: "the note, in a Notebook named after this Run",
          deleteAt: "https://notebooklm.google.com",
        },
        {
          what: "the picture, in the same Notebook",
          deleteAt: "https://notebooklm.google.com",
        },
      ],
      followed: ["shape", "detail", "style"],
    });
  });

  test("a note of 500,000 words is taken, and one word more is refused and never cut", () => {
    expect(withText(words(500_000)).kind).toBe("planned");
    expect(
      refusalIn({
        ...plainRequest,
        source: { name: "tides.md", text: words(500_001) },
      }),
    ).toBe(
      "The note has 500001 words, and NotebookLM takes at most 500000. Shorten the note. It is never cut for you.",
    );
  });

  test("a request text of 5,000 characters is taken, and one more is refused and never cut", () => {
    const room = 5000 - `${wholeFocus}\nFocus on: `.length;
    const withFocus = (length: number) =>
      refusalIn({ ...plainRequest, focus: "a".repeat(length) });
    expect(withFocus(room)).toBe("planned");
    expect(withFocus(room + 1)).toBe(
      "The request to NotebookLM has 5001 characters, and Content Studio sends at most 5000. Shorten the key message or the focus. They are never cut for you.",
    );
  });

  test("an empty note is refused", () => {
    expect(withText(" \n").kind).toBe("refused");
  });
});

function causeIn(answer: InfographicAnswer): string {
  if (answer.kind !== "not-taken") throw new Error(`Got ${answer.kind}.`);
  return answer.cause;
}

describe("the sign-in", () => {
  test.each(["expired", "signed-out"] as const)(
    "a sign-in that is %s is refused before the note is sent, with how to sign in",
    async (signIn) => {
      const fake = new FakeNotebookNlm({ signIn });
      expect(
        await notebookStudio(fake).draw(run, plainRequest, yes, signal),
      ).toEqual({
        kind: "sign-in",
        repair:
          "run agent-content-studio setup at this Mac's own screen, or through screen sharing, to sign in to NotebookLM",
      });
      expect(fake.calls).toEqual([["--version"], ["login", "--check"]]);
    },
  );

  test("an account nlm cannot name is refused before the note is sent, with the cause", async () => {
    const fake = new FakeNotebookNlm({ signIn: "no-account-line" });
    expect(
      causeIn(await notebookStudio(fake).draw(run, plainRequest, yes, signal)),
    ).toContain("nlm printed no account");
    expect(fake.notebooks).toEqual([]);
  });

  test("no Sign-in Adapter and no nlm are each refused with the cause", async () => {
    const { start } = startsIn(new FakeNotebookNlm());
    const draw = (
      signIn: Parameters<typeof notebookInfographicStudioFor>[0],
      find: Parameters<typeof notebookInfographicStudioFor>[1],
    ) => {
      const port = notebookInfographicStudioFor(
        signIn,
        find,
        madeUpClock(),
        {},
      ).make(start);
      if (port.takes !== "note") throw new Error("It takes a note.");
      return port.draw(run, plainRequest, yes, signal, start);
    };
    const missing = { kind: "missing", module: "made-up" } as const;
    expect(causeIn(await draw(missing, foundAt("/made-up/nlm")))).toContain(
      "no Adapter",
    );
    expect(causeIn(await draw(missing, notInstalled))).toBe(
      "nlm is not on PATH",
    );
  });
});

test("nlm gets no sign-in, folder rule or colour from the environment, and never refreshes by itself", async () => {
  const { start, requests } = startsIn(new FakeNotebookNlm());
  const port = notebookAdapter("/made-up/nlm", {
    PATH: "/made-up",
    NOTEBOOKLM_COOKIES: "made-up",
    NOTEBOOKLM_DOWNLOAD_DIR: "made-up",
    NOTEBOOKLM_ALLOWED_FILE_DIRS: "made-up",
    FORCE_COLOR: "1",
  }).make(start);
  await port.look(run);
  expect(
    requests
      .filter(({ args }) => args?.[0] === "notebook")
      .map(({ environment }) => environment),
  ).toEqual([{ PATH: "/made-up", NOTEBOOKLM_DISABLE_HEADLESS_REFRESH: "1" }]);
});

test("the account check asks about the same sign-in the note is uploaded with, whatever cookies the environment holds", async () => {
  const { start, requests } = startsIn(new FakeNotebookNlm());
  const port = notebookAdapter("/made-up/nlm", {
    PATH: "/made-up",
    NOTEBOOKLM_COOKIES: "another-made-up-account",
  }).make(start);
  if (port.takes !== "note") throw new Error("It takes a note.");
  expect((await port.draw(run, plainRequest, yes, signal, start)).kind).toBe(
    "done",
  );
  const ran = requests.map(({ args }) => args?.slice(0, 2).join(" "));
  expect(ran).toContain("source add");
  expect(ran).toContain("login --check");
  expect(
    requests.filter(
      ({ environment }) => environment?.["NOTEBOOKLM_COOKIES"] !== undefined,
    ),
  ).toEqual([]);
});

test("a draw that was given no way to start a program changes nothing, and says so", async () => {
  const fake = new FakeNotebookNlm();
  const port = notebookAdapter("/made-up/nlm").make(startsIn(fake).start);
  if (port.takes !== "note") throw new Error("It takes a note.");
  expect(causeIn(await port.draw(run, plainRequest, yes, signal))).toContain(
    "this command starts no program",
  );
  expect({ notebooks: fake.notebooks, jobs: fake.jobs }).toEqual({
    notebooks: [],
    jobs: [],
  });
});

type Options = NonNullable<Parameters<typeof skeleton>[0]>;

async function planned(options: Options) {
  const cli = skeleton(options);
  writeFileSync(join(cli.home, "tides.md"), noteText);
  const { data, message } = await cli.run([
    "infographic",
    "make",
    "plan",
    "--source",
    "tides.md",
    "--key-message",
    keyMessage,
  ]);
  const command: unknown = Reflect.get(Object(data), "yesCommand");
  if (!Array.isArray(command)) throw new Error(message);
  return {
    ...cli,
    make: (...more: readonly string[]) =>
      cli.run([...command.map(String), ...more]),
  };
}

describe("infographic make with NotebookLM", () => {
  test("starts the real program path and saves the whole picture as a Preview", async () => {
    const { fake, path } = notebookNlmProgram();
    const cli = await planned({ infographicAdapter: notebookAdapter(path) });
    expect(fake.calls).toEqual([]);
    expect(await cli.make()).toMatchObject({ causeCode: "SUCCESS_COMPLETED" });
    expect(fake.jobs).toHaveLength(1);
    const saved = new Catalogue(join(cli.stateRoot, "catalogue")).imagePath(
      ArtifactKey.forRun(runKeyOf("run-test-1")),
      "preview",
    );
    expect(new Uint8Array(readFileSync(saved))).toEqual(
      new Uint8Array(madeUpInfographic),
    );
  });

  test("a file that is not a whole picture never becomes a Preview", async () => {
    const fake = new FakeNotebookNlm({ download: "broken" });
    const cli = await planned({ infographicStudio: notebookStudio(fake) });
    const made = await cli.make();
    expect(made.causeCode).not.toBe("SUCCESS_COMPLETED");
    expect(made.message).toContain("cannot use");
    expect(made.message).toContain(
      "Next: run the same infographic make command, with the same yes, to fetch it again.",
    );
    expect(await cli.run(["state", "report"])).toMatchObject({
      data: { artifacts: [] },
    });
    fake.become({ download: "whole" });
    expect((await cli.make()).causeCode).toBe("SUCCESS_COMPLETED");
    expect(fake.jobs).toHaveLength(1);
  });

  test.each([
    ["usage-both", "Try again after 2027-01-05 03:00 UTC."],
    ["usage-unknown", "The Studio did not say when"],
  ] as const)(
    "a limit (%s) says when to try again, and the same command then works",
    async (usage, said) => {
      const fake = new FakeNotebookNlm({ create: "limit", usage });
      const cli = await planned({ infographicStudio: notebookStudio(fake) });
      expect((await cli.make()).message).toContain(said);
      fake.become({ create: "started" });
      expect((await cli.make()).causeCode).toBe("SUCCESS_COMPLETED");
      expect(fake.notebooks).toHaveLength(1);
    },
  );

  test("the same yes with --studio openai names NotebookLM as the Studio that has the Run", async () => {
    const fake = new FakeNotebookNlm({ create: "limit" });
    const cli = await planned({
      infographicStudio: notebookStudio(fake),
      openAiInfographicStudio: () => ({
        kind: "ready",
        port: new FakeOutlineInfographicStudio(),
      }),
    });
    await cli.make();
    const other = await cli.make("--studio", "openai");
    expect(other.causeCode).toBe("DOMAIN_YES_MISMATCH");
    expect(other.message).toContain(
      "already started with this yes in NotebookLM",
    );
    expect(other.message).toContain("leave out --studio");
  });

  test("the wrong nlm is named as the cause, not the sign-in, and the same command then works", async () => {
    const fake = new FakeNotebookNlm({ version: "old-version" });
    const cli = await planned({ infographicStudio: notebookStudio(fake) });
    const { message } = await cli.make();
    expect(message).toContain("the nlm this tool found is not version 0.20.3");
    expect(message).not.toContain("sign in");
    expect(fake.notebooks).toEqual([]);
    fake.become({ version: "version" });
    expect((await cli.make()).causeCode).toBe("SUCCESS_COMPLETED");
  });

  const creates = [
    "started",
    "limit",
    "limit-and-started",
    "rejected",
    "no-clear-answer",
    "lost-answer",
  ] as const;
  const lateness = (create: (typeof creates)[number]) =>
    create === "limit-and-started" ? [0, 2, 4, 7] : [0, 2, 4, 1000];
  const cases = creates.flatMap((create) =>
    lateness(create).flatMap((looksUntilListed) =>
      [0, 3].flatMap((looksUntilDone) =>
        (["listed", "unreadable"] as const).map((studioStatus) => ({
          create,
          looksUntilListed,
          looksUntilDone,
          studioStatus,
        })),
      ),
    ),
  );

  test("whatever nlm answers and however late a Job is listed, one yes never starts a second Job, unless a clear limit was untrue for over seven looks", async () => {
    for (const script of cases) {
      const fake = new FakeNotebookNlm(script);
      const cli = await planned({ infographicStudio: notebookStudio(fake) });
      const about = JSON.stringify(script);
      await cli.make();
      fake.become({ signIn: "expired" });
      await cli.make();
      fake.become({
        signIn: "signed-in",
        studioStatus: "listed",
        create: "started",
      });
      let last = "";
      for (let attempt = 0; attempt < 10; attempt += 1)
        last = (await cli.make()).message;
      const neverStarted =
        script.create === "rejected" ||
        (script.create === "limit" && script.studioStatus === "unreadable");
      expect(fake.jobs.length, about).toBe(neverStarted ? 0 : 1);
      if (fake.jobs.length === 1 && script.looksUntilListed < 1000)
        expect(last, about).toContain("Preview");
      if (fake.jobs.length === 0 || script.looksUntilListed === 1000)
        expect(last, about).not.toContain("is waiting for you");
    }
  });
});
