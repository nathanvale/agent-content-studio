import { expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256Of } from "../src/keep/rules.ts";
import { infographicMakeProcessPath } from "./support/infographic-make-process.ts";
import { setTestSpendingCap } from "./support/meme.ts";
import {
  keepYes,
  keyMessage,
  madeUpOutline,
  noteStudio,
  noteText,
  outlineStudio,
} from "./support/infographic.ts";

const matching = (pattern: RegExp): unknown => expect.stringMatching(pattern);

const opening = `Infographic ${JSON.stringify(keyMessage)}.`;

async function paidStudio() {
  const studio = outlineStudio();
  await setTestSpendingCap(studio.stateRoot);
  return studio;
}

function changed(
  command: readonly string[],
  name: string,
  value: string,
): string[] {
  return command.map((item, at) => (command[at - 1] === name ? value : item));
}

function valueOf(command: readonly string[], name: string): string {
  return command[command.indexOf(name) + 1] ?? "";
}

test("a yes sends the note once and saves the picture, the note and what made them", async () => {
  const { yes, run, drawing, stateRoot, home } = noteStudio();
  const command = await yes("--focus", "where crabs hide");
  const made = await run(command);
  const picture = join(
    stateRoot,
    "catalogue/artifacts/art-run-test-1.preview.png",
  );
  expect(made.message).toBe(
    `${opening} Picture: ${picture}. Its Preview art-run-test-1 is waiting for you. Next: check it with infographic check art-run-test-1. There is nothing to try again.`,
  );
  expect(made).toMatchObject({
    causeCode: "SUCCESS_COMPLETED",
    data: {
      run: "run-test-1",
      artifact: "art-run-test-1",
      stage: "preview",
      image: picture,
      provenance: {
        studio: "fake-note-studio",
        madeBy: "fake",
        madeAt: "1970-01-01T00:00:00.000Z",
        requestSha256: valueOf(command, "--yes"),
        askedBy: "me",
        keyMessage,
        sourceName: "tides.md",
        sourceSha256: sha256Of(new TextEncoder().encode(noteText)),
        settings: {
          shape: "tall",
          detail: "standard",
          style: null,
          focus: "where crabs hide",
        },
        outline: null,
        cost: null,
      },
    },
  });
  expect(sha256Of(readFileSync(picture))).toBe(sha256Of(drawing.image));
  expect(
    readFileSync(
      join(stateRoot, "catalogue/artifacts/art-run-test-1.source.md"),
      "utf8",
    ),
  ).toBe(noteText);
  expect(
    JSON.parse(
      readFileSync(join(stateRoot, "catalogue/runs/run-test-1.json"), "utf8"),
    ),
  ).toMatchObject({
    infographic: { source: { path: join(home, "tides.md") } },
  });
  expect(drawing.sent).toEqual([
    {
      run: "run-test-1",
      request: {
        shape: "tall",
        detail: "standard",
        style: null,
        source: { name: "tides.md", text: noteText },
        keyMessage,
        focus: "where crabs hide",
      },
    },
  ]);
});

test("a Studio that draws from an Outline gets no note, and its cost counts in the month", async () => {
  const { yes, run, drawing } = await paidStudio();
  const made = await run(await yes());
  expect(made).toMatchObject({
    causeCode: "SUCCESS_COMPLETED",
    data: {
      provenance: {
        outline: {
          takeaways: [{ lines: [4] }, { lines: [] }],
        },
        cost: { usCents: 6.5, costFrom: "usage" },
      },
    },
  });
  expect(JSON.stringify(drawing.sent)).not.toContain("tides");
  expect(JSON.stringify(drawing.sent)).not.toContain("lines");
  const month = await run(["spending", "show"]);
  expect(month.message).toContain("total 6.5 US cents");
});

test("the same command after the picture is saved says where the Preview is and sends nothing", async () => {
  const { yes, run, drawing } = noteStudio();
  const command = await yes();
  await run(command);
  const again = await run(command);
  expect(again.causeCode).toBe("DOMAIN_RUN_USED");
  expect(again.message).toContain(
    "art-run-test-1.preview.png. Its Preview art-run-test-1 is waiting for you.",
  );
  expect(drawing.sent).toHaveLength(1);
});

test.each([
  ["--yes", "0".repeat(64)],
  ["--run", "another-run"],
  ["--key-message", "Crabs like the sun."],
  ["--shape", "wide"],
  ["--detail", "concise"],
  ["--style", "bold"],
  ["--focus", "the beach"],
])(
  "a yes is only for what was shown: a changed %s sends and saves nothing",
  async (name, value) => {
    const { yes, run, drawing, stateRoot } = noteStudio();
    const command = await yes("--style", "sketch", "--focus", "the rocks");
    const refused = await run(changed(command, name, value));
    expect(refused.causeCode).toBe("DOMAIN_YES_MISMATCH");
    expect(refused.message).toContain("This command sent nothing to a Studio.");
    expect(drawing.sent).toEqual([]);
    expect(existsSync(stateRoot)).toBe(false);
    expect((await run(command)).causeCode).toBe("SUCCESS_COMPLETED");
    expect(drawing.sent).toHaveLength(1);
  },
);

test("one more space at the end of the note or the Outline needs a new yes", async () => {
  const files = {
    "tides.md": noteText,
    "outline.json": JSON.stringify(madeUpOutline),
  };
  for (const [name, text] of Object.entries(files)) {
    const { yes, run, home, drawing } = await paidStudio();
    const command = await yes();
    writeFileSync(join(home, name), `${text} `);
    expect((await run(command)).causeCode).toBe("DOMAIN_YES_MISMATCH");
    writeFileSync(join(home, name), text);
    expect((await run(command)).causeCode).toBe("SUCCESS_COMPLETED");
    expect(drawing.sent).toHaveLength(1);
  }
});

test.each([
  [
    { kind: "limit", until: "2027-01-02T09:29:15Z" },
    "Next: run the same infographic make command, with the same yes, once the limit has passed. Try again after 2027-01-02 09:30 UTC.",
  ],
  [
    { kind: "limit", until: null },
    "The Studio did not say when it takes requests again. Try again tomorrow.",
  ],
  [
    { kind: "limit", until: "soon" },
    "The Studio did not say when it takes requests again. Try again tomorrow.",
  ],
  [
    { kind: "sign-in", repair: "Sign in on the made-up page." },
    "Next: Sign in on the made-up page, then run the same infographic make command, with the same yes. Try again as soon as you are signed in.",
  ],
] as const)(
  "after %o the same command and yes go on, and nothing is counted as spent",
  async (answer, next) => {
    const { yes, run, drawing } = await paidStudio();
    const command = await yes();
    drawing.answer = answer;
    const stopped = await run(command);
    expect(stopped.causeCode).toBe("DOMAIN_IMAGE_NOT_DRAWN");
    expect(stopped.message).toStartWith(`${opening} fake-outline-studio `);
    expect(stopped.message).toContain(next);
    expect((await run(["spending", "show"])).message).toContain(
      "total 0 US cents",
    );
    drawing.answer = undefined;
    expect((await run(command)).causeCode).toBe("SUCCESS_COMPLETED");
    expect(drawing.sent).toHaveLength(1);
  },
);

test.each([
  [
    { kind: "blocked", cause: "No crabs allowed." },
    "fake-outline-studio refused to draw it: No crabs allowed. Next: change what it refused, then run infographic make plan for a new Run. Try again once that is changed.",
  ],
  [
    {
      kind: "failed",
      causeCode: "made-up",
      message: "It ran out of ink",
      sent: true,
      paid: "no",
      usage: null,
    },
    "fake-outline-studio gave no usable picture: It ran out of ink. It cost nothing. Next: run infographic make plan again for a new Run, whenever you like.",
  ],
] as const)(
  "an answer without a picture ends the Run for good: %o",
  async (answer, text) => {
    const { yes, run, drawing } = await paidStudio();
    const command = await yes();
    drawing.answer = answer;
    const first = await run(command);
    expect(first.causeCode).toBe("DOMAIN_IMAGE_NOT_DRAWN");
    expect(first.message).toBe(`${opening} ${text}`);
    drawing.answer = undefined;
    expect((await run(command)).message).toBe(first.message);
    expect(drawing.sent).toHaveLength(1);
  },
);

test("a broken picture is not saved, and the message says what it cost", async () => {
  const { yes, run, drawing, stateRoot } = await paidStudio();
  drawing.image = drawing.image.slice(0, -20);
  const broken = await run(await yes());
  expect(broken.causeCode).toBe("DOMAIN_IMAGE_NOT_DRAWN");
  expect(broken.message).toContain("a file this tool cannot use");
  expect(broken.message).toContain("It cost 6.5 US cents.");
  expect(existsSync(join(stateRoot, "catalogue/artifacts"))).toBe(false);
});

test("a slow picture is collected later by the same command, without a second request", async () => {
  const { yes, run, drawing } = await paidStudio();
  const command = await yes();
  drawing.answer = { kind: "drawing" };
  const slow = await run(command);
  expect(slow.causeCode).toBe("DOMAIN_IMAGE_DRAWING");
  expect(slow.message).toContain(
    "fake-outline-studio is still drawing it. Next: run the same infographic make command, with the same yes, to collect the picture; the request is not sent twice. Try again in a few minutes.",
  );
  expect((await run(command)).causeCode).toBe("DOMAIN_IMAGE_DRAWING");
  drawing.finish("run-test-1");
  expect((await run(command)).causeCode).toBe("SUCCESS_COMPLETED");
  expect(drawing.sent).toHaveLength(1);
});

test("a request that got no answer stays in doubt and counts at its estimate, until the Studio lists its picture", async () => {
  const { yes, run, drawing } = await paidStudio();
  const command = await yes();
  drawing.answer = new Error("The line dropped");
  const lost = await run(command);
  expect(lost.causeCode).toBe("DOMAIN_IMAGE_IN_DOUBT");
  expect(lost.message).toStartWith(
    `${opening} It is in doubt: the request was sent to fake-outline-studio, and no answer came back: The line dropped. It may have cost money. The request is never sent again. Next: look in fake-outline-studio for the picture. Try the same command again at any time; it only looks.`,
  );
  drawing.answer = undefined;
  expect((await run(command)).causeCode).toBe("DOMAIN_IMAGE_IN_DOUBT");
  expect((await run(["spending", "show"])).message).toContain(
    "total 7 US cents",
  );
  drawing.finish("run-test-1");
  expect((await run(command)).causeCode).toBe("SUCCESS_COMPLETED");
  expect((await run(["spending", "show"])).message).toContain(
    "total 6.5 US cents",
  );
  expect(drawing.sent).toHaveLength(1);
});

test("a second command while the first is out is told to wait, and sends nothing", async () => {
  const { yes, run, drawing } = noteStudio();
  const command = await yes();
  const seen: Awaited<ReturnType<typeof run>>[] = [];
  drawing.onSend = async () => {
    seen.push(await run(command));
  };
  expect((await run(command)).causeCode).toBe("SUCCESS_COMPLETED");
  expect(seen).toMatchObject([
    {
      causeCode: "DOMAIN_CHANGE_HELD",
      message: matching(
        /^Infographic "Low tide.*This command sent nothing to a Studio\. .*Wait .*then run this command again\./,
      ),
    },
  ]);
  expect(drawing.sent).toHaveLength(1);
});

test("the monthly cap stops an infographic before anything is sent", async () => {
  const { yes, run, drawing } = outlineStudio();
  const planned = await run(["spending", "cap", "plan", "--usd", "0.01"]);
  const cap: unknown = Reflect.get(Object(planned.data), "yesCommand");
  if (!Array.isArray(cap)) throw new Error("The cap Plan gave no yesCommand.");
  await run(cap.map(String));
  const stopped = await run(await yes());
  expect(stopped.causeCode).toBe("DOMAIN_SPENDING_REFUSED");
  expect(stopped.message).toStartWith(
    `${opening} This command sent nothing to a Studio. `,
  );
  expect(drawing.sent).toEqual([]);
});

test("a Run asked for by one person is not taken over under another name", async () => {
  const { yes, run, drawing } = noteStudio();
  const command = await yes();
  drawing.answer = { kind: "limit", until: null };
  await run([...command, "--asked-by", "sam"]);
  drawing.answer = undefined;
  const other = await run(command);
  expect(other.causeCode).toBe("DOMAIN_RUN_USED");
  expect(other.message).toContain("Pass --asked-by sam.");
  expect(drawing.sent).toEqual([]);
});

test.each([
  ["before", "SUCCESS_COMPLETED", 1],
  ["after", "DOMAIN_IMAGE_IN_DOUBT", 0],
] as const)(
  "killed just %s the request goes out, the next command ends as %s",
  async (moment, causeCode, sent) => {
    const { yes, run, drawing, stateRoot } = await paidStudio();
    const command = await yes();
    const child = Bun.spawnSync([
      process.execPath,
      infographicMakeProcessPath,
      stateRoot,
      moment,
      valueOf(command, "--run"),
      ...command,
    ]);
    expect(child.signalCode).toBe("SIGKILL");
    expect(
      existsSync(join(stateRoot, "catalogue/sent/run-test-1.1.json")),
    ).toBe(moment === "after");
    expect((await run(command)).causeCode).toBe(causeCode);
    expect((await run(command)).causeCode).toBe(
      moment === "after" ? causeCode : "DOMAIN_RUN_USED",
    );
    expect(drawing.sent).toHaveLength(sent);
  },
);

test("refused before sending: the message opens with the note's name while there is no key message", async () => {
  const { run, drawing } = noteStudio();
  const refused = await run([
    "infographic",
    "make",
    "--source",
    "no-such-note.md",
    "--run",
    "run-test-1",
    "--yes",
    "0".repeat(64),
  ]);
  expect(refused.causeCode).toBe("DOMAIN_SOURCE_UNREADABLE");
  expect(refused.message).toBe(
    'Infographic "no-such-note.md". This command sent nothing to a Studio. No Source file at no-such-note.md. Pass --source with the path of an existing Markdown file. Try again once that is done.',
  );
  expect(drawing.sent).toEqual([]);
});

test("a Run key that belongs to other work is refused before anything is sent", async () => {
  const { yes, run, drawing, note } = noteStudio();
  const command = await yes();
  await run(["artifact", "make", "--source", note, "--run", "run-test-1"]);
  const refused = await run(command);
  expect(refused.causeCode).toBe("DOMAIN_RUN_USED");
  expect(refused.message).toContain("Run run-test-1 belongs to other work.");
  expect(drawing.sent).toEqual([]);
});

test("a damaged sent record stops the command, and nothing is sent", async () => {
  const { yes, run, drawing, stateRoot } = noteStudio();
  const command = await yes();
  drawing.answer = { kind: "limit", until: null };
  await run(command);
  drawing.answer = undefined;
  writeFileSync(join(stateRoot, "catalogue/sent/run-test-1.1.json"), "{");
  const refused = await run(command);
  expect(refused.causeCode).toBe("DOMAIN_STATE_UNREADABLE");
  expect(refused.message).toContain(
    "the request may already be with the Studio",
  );
  expect(refused.message).toContain("A new Plan may cost again.");
  expect(drawing.sent).toEqual([]);
});

test("a Run key with a Studio Job and no picture yet is refused before anything is sent", async () => {
  const { yes, run, drawing, note, stateRoot } = noteStudio();
  const command = await yes();
  await run(["artifact", "make", "--source", note, "--run", "run-test-1"]);
  rmSync(join(stateRoot, "catalogue/artifacts"), { recursive: true });
  const refused = await run(command);
  expect(refused.causeCode).toBe("DOMAIN_RUN_USED");
  expect(drawing.sent).toEqual([]);
});

test("a Run that was begun for another request is refused before anything is sent", async () => {
  const first = await paidStudio();
  first.drawing.answer = { kind: "limit", until: null };
  await first.run(await first.yes());
  const { yes, run, drawing } = outlineStudio(madeUpOutline, {
    stateFolder: first.stateRoot,
  });
  const refused = await run(await yes("--shape", "wide"));
  expect(refused.causeCode).toBe("DOMAIN_RUN_USED");
  expect(refused.message).toContain("was started for something else");
  expect(drawing.sent).toEqual([]);
});

test("of two infographics at the same moment, only one is sent when the cap has room for one", async () => {
  const { yes, run, drawing, stateRoot } = outlineStudio();
  await setTestSpendingCap(stateRoot, "0.10");
  const commands = [await yes(), await yes()];
  const ended = await Promise.all(commands.map((command) => run(command)));
  expect(ended.map(({ causeCode }) => causeCode)).toContain(
    "SUCCESS_COMPLETED",
  );
  expect(drawing.sent).toHaveLength(1);
});

test("a picture the Studio hands over is saved even when the Studio does not list it", async () => {
  for (const studio of [noteStudio(), await paidStudio()]) {
    const command = await studio.yes();
    studio.drawing.isLate = true;
    const made = await studio.run(command);
    expect(made.causeCode).toBe("SUCCESS_COMPLETED");
    expect(
      readFileSync(
        join(
          studio.stateRoot,
          "catalogue/artifacts/art-run-test-1.preview.png",
        ),
      ),
    ).toEqual(Buffer.from(studio.drawing.image));
    expect(studio.drawing.sent).toHaveLength(1);
  }
});

test("a broken picture with no known cost keeps its estimate held on a paid Studio, and costs nothing on a free one", async () => {
  const paid = await paidStudio();
  const free = noteStudio();
  const said: string[] = [];
  for (const studio of [paid, free]) {
    const command = await studio.yes();
    studio.drawing.usage = null;
    studio.drawing.image = studio.drawing.image.slice(0, -20);
    said.push((await studio.run(command)).message);
  }
  expect(said[0]).toContain("It may have cost money.");
  expect(said[1]).toContain("It cost nothing.");
  expect((await paid.run(["spending", "show"])).message).toContain(
    "total 7 US cents",
  );
});

test("make for a picture that is already final says it is kept, not that it waits", async () => {
  const studio = noteStudio();
  const command = await studio.yes();
  await studio.run(command);
  await studio.run(await keepYes(studio));
  const again = await studio.run(command);
  expect(again.causeCode).toBe("DOMAIN_RUN_USED");
  expect(again.message).toBe(
    `${opening} Picture: ${join(studio.stateRoot, "catalogue/artifacts/art-run-test-1.final.png")}. It is final, and your Keep folder holds its copy. There is nothing more to do.`,
  );
  expect(studio.drawing.sent).toHaveLength(1);
});
