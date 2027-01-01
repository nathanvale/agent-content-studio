import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RunKey } from "../src/artifact/rules.ts";
import { Catalogue } from "../src/catalogue/catalogue.ts";
import { parseRun, runJson } from "../src/catalogue/run-record.ts";
import type { RunRecord } from "../src/catalogue/run-record.ts";
import { reserveDrawSpending } from "../src/commands/draw-spending.ts";
import { unfinishedRunsIn } from "../src/commands/pack-next-runs.ts";
import { centsToCost } from "../src/spending/cost.ts";
import { FakeImageStudio } from "./support/fakes/image-studio.ts";
import {
  collectAllFiles,
  madeUpConcept,
  planMeme,
  setTestSpendingCap,
  writeConcept,
} from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";

const raw = {
  run: "low-tide",
  requestSha256: "a".repeat(64),
  askedBy: "made-up",
  infographic: {
    studio: "fake-outline-studio",
    keyMessage: "Look for crabs at low tide.",
    source: {
      name: "tides.md",
      path: "/made-up/tides.md",
      sha256: "b".repeat(64),
    },
  },
};
const spending = {
  order: 1,
  day: "2027-01-01",
  month: "2027-01",
  reserved: 70_000,
  settled: null,
  ending: null,
  causeCode: null,
};

function recordOf(value: unknown): RunRecord {
  const record = parseRun(value);
  if (record === undefined) throw new Error("The made-up Run was refused.");
  return record;
}

test.each([raw, { ...raw, spending }])(
  "an infographic Run reads back exactly as it was written",
  (written) => {
    const record = recordOf(written);
    expect(record.kind).toBe("infographic");
    expect(runJson(record)).toEqual(written);
  },
);

const own = raw.infographic;
test.each<[string, unknown]>([
  ["no key message", { ...own, keyMessage: "" }],
  ["a key message over two lines", { ...own, keyMessage: "One\ntwo" }],
  ["no Studio", { ...own, studio: "" }],
  ["no note", { ...own, source: undefined }],
  ["a note with no path", { ...own, source: { ...own.source, path: "" } }],
  ["a note with no name", { ...own, source: { ...own.source, name: "" } }],
  [
    "a note fingerprint that is not one",
    { ...own, source: { ...own.source, sha256: "b" } },
  ],
  ["a note field nobody knows", { ...own, source: { ...own.source, a: 1 } }],
  ["a field nobody knows", { ...own, a: 1 }],
])("an infographic Run with %s is refused", (_title, infographic) => {
  expect(parseRun({ ...raw, infographic })).toBeUndefined();
});

test.each<[string, object]>([
  [
    "a meme's Studio beside it",
    { imageStudio: { kind: "studio", studio: "a" } },
  ],
  ["no person", { askedBy: "" }],
  ["a request fingerprint that is not one", { requestSha256: "a" }],
  ["damaged spending", { spending: { ...spending, order: 0 } }],
])("an infographic Run with %s is refused", (_title, change) => {
  expect(parseRun({ ...raw, ...change })).toBeUndefined();
});

async function withInfographicRun(imageStudio = new FakeImageStudio()) {
  const studio = skeleton({ imageStudio });
  await setTestSpendingCap(studio.stateRoot, "0.15");
  const catalogue = new Catalogue(join(studio.stateRoot, "catalogue"));
  await catalogue.createRun(recordOf(raw));
  const source = join(studio.home, "tides.md");
  writeFileSync(source, "Look at low tide.\n");
  return {
    studio,
    catalogue,
    concept: writeConcept(studio, madeUpConcept),
    source,
  };
}

const notMeme = "Run low-tide is an infographic Run";
test.each<
  [string, (given: { concept: string; source: string }) => string[], string]
>([
  ["meme look", () => ["meme", "look", "low-tide"], notMeme],
  [
    "meme remove plan",
    () => ["meme", "remove", "plan", "low-tide"],
    `${notMeme}, not a meme Run. Nothing was removed.`,
  ],
  [
    "meme make plan --try-again",
    ({ concept }) => [
      "meme",
      "make",
      "plan",
      "--concept",
      concept,
      "--try-again",
      "low-tide",
    ],
    `${notMeme}, not a meme Run. --try-again starts only`,
  ],
  [
    "meme make --give-up",
    () => ["meme", "make", "--run", "low-tide", "--give-up"],
    `${notMeme}, not a meme Run. Nothing was given up.`,
  ],
  [
    "artifact make",
    ({ source }) => [
      "artifact",
      "make",
      "--source",
      source,
      "--run",
      "low-tide",
    ],
    notMeme,
  ],
])("%s leaves an infographic Run alone", async (_title, asked, message) => {
  const { studio, concept, source } = await withInfographicRun();
  const files = () =>
    collectAllFiles(join(studio.stateRoot, "catalogue"))
      .toSorted()
      .map((path) => [path, readFileSync(path, "utf8")]);
  const before = files();
  const answer = await studio.run(asked({ concept, source }));
  expect(answer.message).toContain(message);
  expect(answer.causeCode).not.toStartWith("SUCCESS");
  expect(files()).toEqual(before);
});

test("a meme's yes sends nothing once its Run key belongs to an infographic", async () => {
  const imageStudio = new FakeImageStudio();
  const { studio, catalogue } = await withInfographicRun(imageStudio);
  const { run, yes } = await planMeme(studio, madeUpConcept);
  await catalogue.createRun(recordOf({ ...raw, run }));
  const answer = await studio.run(yes);
  expect(answer).toMatchObject({ causeCode: "DOMAIN_RUN_USED" });
  expect(answer.message).toContain(`Run ${run} is an infographic Run`);
  expect(imageStudio.calls.filter((call) => call.startsWith("draw"))).toEqual(
    [],
  );
});

test("an infographic Run is not listed among unfinished meme Runs", async () => {
  const { catalogue } = await withInfographicRun();
  expect(await unfinishedRunsIn(catalogue)).toEqual([]);
});

test("an open infographic cost counts against a meme, and only its own Studio frees it", async () => {
  const { catalogue } = await withInfographicRun();
  const reserve = async (name: string, cents: number, asked: string[]) => {
    const run = RunKey.parse(name);
    if (!run.ok) throw new Error(run.cause);
    return reserveDrawSpending({
      transaction: {
        record: (_effect, operation) => operation(),
        notNeeded: () => Promise.resolve(),
      },
      catalogue,
      clock: { now: () => 0, wait: () => Promise.resolve(), timeZone: "UTC" },
      signal: new AbortController().signal,
      draw: {
        run: run.value,
        cost: centsToCost(cents),
        look: () => Promise.resolve({ kind: "not-sent" }),
        studios: ["openai", "fake-outline-studio"].map((studio) => ({
          name: studio,
          look: (looked) => {
            asked.push(`${studio} ${looked.text}`);
            return Promise.resolve({ kind: "not-sent" });
          },
        })),
      },
    });
  };
  expect((await reserve("low-tide", 10, [])).ok).toBe(true);
  await catalogue.createRun(
    recordOf({
      run: "made-up-meme",
      requestSha256: "c".repeat(64),
      askedBy: "made-up",
      imageStudio: { kind: "studio", studio: "openai" },
    }),
  );
  const asked: string[] = [];
  expect(await reserve("made-up-meme", 7, asked)).toMatchObject({
    ok: false,
    causeCode: "DOMAIN_SPENDING_REFUSED",
  });
  expect(asked).toEqual(["fake-outline-studio low-tide"]);
});
