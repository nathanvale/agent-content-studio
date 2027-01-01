import { expect, test } from "bun:test";
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RunKey } from "../src/artifact/rules.ts";
import { Catalogue } from "../src/catalogue/catalogue.ts";
import { askStudio, lookAtRun } from "../src/commands/infographic-ask.ts";
import { FakeOutlineInfographicStudio } from "./support/fakes/infographic-studio.ts";
import { testFolder } from "./support/test-folder.ts";

const containing = (text: string): unknown => expect.stringContaining(text);

const requestSha256 = "a".repeat(64);
const request = {
  shape: "tall",
  detail: "standard",
  style: null,
  keyMessage: "Look for crabs at low tide.",
  takeaways: [{ words: "Look under rocks", picture: "a crab" }],
  layout: "one column",
} as const;
const paidFailure = {
  kind: "failed",
  causeCode: "made-up",
  message: "The made-up Studio stopped",
  sent: true,
  paid: "yes",
  usage: { usCents: 6.5, costFrom: "usage" },
} as const;

function opened() {
  const parsed = RunKey.parse("low-tide");
  if (!parsed.ok) throw new Error(parsed.cause);
  const run = parsed.value;
  const catalogue = new Catalogue(testFolder("infographic-ask-"));
  const studio = new FakeOutlineInfographicStudio();
  const { drawing } = studio;
  const asked = {
    catalogue,
    run,
    requestSha256,
    studio: studio.studio,
    isPaid: true,
    hasStarted: true,
    look: (looked: RunKey) => studio.look(looked),
    draw: () => studio.draw(run, request),
  };
  return {
    drawing,
    asked,
    ask: (change: Partial<typeof asked> = {}) =>
      askStudio({ ...asked, ...change }),
    look: () => lookAtRun(asked),
    files: () => {
      try {
        return readdirSync(join(catalogue.root, "sent")).toSorted();
      } catch {
        return [];
      }
    },
    sentFile: join(catalogue.root, "sent", "low-tide.1.json"),
  };
}

test("asking twice sends one request and gives the same picture", async () => {
  const { ask, drawing } = opened();
  const first = await ask();
  expect(first).toEqual({
    kind: "done",
    image: drawing.image,
    usage: { usCents: 6.5, costFrom: "usage" },
  });
  expect(await ask()).toEqual(first);
  expect(drawing.sent).toEqual([{ run: "low-tide", request }]);
});

test("the sent record is on disk before the Studio is asked", async () => {
  const { ask, drawing, files } = opened();
  const seen: (readonly string[])[] = [];
  drawing.onSend = () => {
    seen.push(files());
  };
  await ask();
  expect(seen).toEqual([["low-tide.1.json"]]);
});

test("a second ask while the first is out sends nothing", async () => {
  const { ask, drawing } = opened();
  const answers: string[] = [];
  drawing.onSend = async () => {
    answers.push((await ask()).kind);
    drawing.isLate = true;
    answers.push((await ask()).kind);
    drawing.isLate = false;
  };
  expect((await ask()).kind).toBe("done");
  expect(answers).toEqual(["drawing", "in-doubt"]);
  expect(drawing.sent).toHaveLength(1);
});

test("of many asks at the same moment, one is sent", async () => {
  const { ask, drawing } = opened();
  await Promise.all(Array.from({ length: 8 }, () => ask()));
  expect(drawing.sent).toHaveLength(1);
});

test("a request with no answer is in doubt for as long as the Studio does not list it, then found", async () => {
  const { ask, look, drawing } = opened();
  drawing.answer = new Error("the line dropped for someone@example.com");
  const lost = await ask();
  expect(lost).toMatchObject({
    kind: "in-doubt",
    causeCode: "no-answer",
    sent: true,
    paid: "unknown",
    message: containing("no answer came back: the line dropped"),
  });
  expect(JSON.stringify(lost)).not.toContain("someone@example.com");
  drawing.answer = undefined;
  for (const answer of [await ask(), await look(), await ask()])
    expect(answer).toMatchObject({
      kind: "in-doubt",
      message: containing("does not list it. It may list it late"),
    });
  expect(drawing.sent).toHaveLength(1);
});

test("a picture the Studio lists late is given without a second request", async () => {
  const { ask, drawing } = opened();
  drawing.answer = new Error("made-up lost reply");
  await ask();
  expect((await ask()).kind).toBe("in-doubt");
  drawing.finish("low-tide");
  expect((await ask()).kind).toBe("done");
  expect(drawing.sent).toHaveLength(1);
});

test("a Studio that cannot be looked at leaves the request in doubt", async () => {
  const { ask, drawing } = opened();
  drawing.answer = new Error("made-up lost reply");
  await ask();
  expect(
    await ask({ look: () => Promise.reject(new Error("made-up outage")) }),
  ).toMatchObject({
    kind: "in-doubt",
    message: containing("made-up outage"),
  });
  expect(drawing.sent).toHaveLength(1);
});

test.each([
  { kind: "limit", until: "2027-01-02T00:00:00Z" },
  { kind: "limit", until: null },
  { kind: "sign-in", repair: "Sign in again." },
  { kind: "not-taken", cause: "No key.", repair: "Store the key." },
] as const)("after %o the next ask is sent, once", async (stopped) => {
  const { ask, look, drawing, files } = opened();
  drawing.answer = stopped;
  expect(await ask()).toEqual(stopped);
  expect(await look()).toEqual({ kind: "not-sent" });
  expect(await ask()).toEqual(stopped);
  expect(drawing.sent).toEqual([]);
  drawing.answer = undefined;
  expect((await ask()).kind).toBe("done");
  expect((await ask()).kind).toBe("done");
  expect(drawing.sent).toHaveLength(1);
  expect(files()).toEqual([
    "low-tide.1.json",
    "low-tide.1.not-sent.json",
    "low-tide.2.json",
    "low-tide.2.not-sent.json",
    "low-tide.3.json",
    "low-tide.3.picture.json",
    "low-tide.3.picture.png",
  ]);
});

test.each([
  paidFailure,
  { kind: "blocked", cause: "The made-up Studio does not draw this" },
] as const)(
  "an answer that ends the request is never asked for again: %o",
  async (ended) => {
    const { ask, drawing } = opened();
    drawing.answer = ended;
    expect(await ask()).toEqual(ended);
    drawing.answer = undefined;
    expect(await ask()).toEqual(ended);
    expect(drawing.sent).toHaveLength(1);
  },
);

test("a file that is not a whole picture is a failure that was paid for, now and later", async () => {
  const { ask, drawing } = opened();
  drawing.image = drawing.image.slice(0, -20);
  for (const answer of [await ask(), await ask()])
    expect(answer).toMatchObject({
      kind: "failed",
      causeCode: "broken-picture",
      sent: true,
      paid: "yes",
      usage: { usCents: 6.5 },
    });
  expect(drawing.sent).toHaveLength(1);
});

test.each([{ requestSha256: "b".repeat(64) }, { studio: "another-studio" }])(
  "a sent record for something else stops the ask: %o",
  async (change) => {
    const { ask, drawing } = opened();
    await ask();
    expect(await ask(change)).toMatchObject({
      kind: "unreadable",
      reason: containing("different request or Studio"),
    });
    expect(drawing.sent).toHaveLength(1);
  },
);

test("a damaged sent record stops the ask", async () => {
  const { ask, drawing, sentFile } = opened();
  await ask();
  writeFileSync(sentFile, "{");
  expect((await ask()).kind).toBe("unreadable");
  expect(drawing.sent).toHaveLength(1);
});

test("a Studio that cannot tell whether it got a request nobody recorded leaves no sent record, and the next ask is sent", async () => {
  const { ask, drawing, files } = opened();
  const unsure = await ask({
    look: () =>
      Promise.resolve({
        kind: "in-doubt",
        causeCode: "made-up",
        message: "The lock is broken.",
        sent: "unknown",
        paid: "unknown",
      }),
  });
  expect(unsure).toEqual({
    kind: "unreadable",
    reason: "The lock is broken. This command sent nothing",
  });
  expect(files()).toEqual([]);
  expect(drawing.sent).toEqual([]);
  expect((await ask()).kind).toBe("done");
  expect(drawing.sent).toHaveLength(1);
});

test.each([
  [false, "no"],
  [true, "unknown"],
] as const)(
  "when isPaid is %s, a lost answer, an unlisted look and a failed look have paid %s",
  async (isPaid, expectedPaid) => {
    const { ask, drawing } = opened();
    drawing.answer = new Error("made-up lost reply");
    expect(await ask({ isPaid })).toMatchObject({
      kind: "in-doubt",
      paid: expectedPaid,
    });
    drawing.answer = undefined;
    expect(await ask({ isPaid })).toMatchObject({
      kind: "in-doubt",
      paid: expectedPaid,
    });
    expect(
      await ask({
        isPaid,
        look: () => Promise.reject(new Error("made-up outage")),
      }),
    ).toMatchObject({
      kind: "in-doubt",
      paid: expectedPaid,
    });
  },
);
