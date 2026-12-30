import { describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { basename, join } from "node:path";
import { RunKey } from "../src/artifact/rules.ts";
import { Catalogue } from "../src/catalogue/catalogue.ts";
import {
  addReaction,
  planRemove,
  scanTreeForMarkers,
  snapshotTree,
} from "./support/meme-remove.ts";
import {
  madeUpConcept,
  planMeme,
  planPromoteMeme,
  setTestSpendingCap,
} from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

type ModelTry = {
  readonly key: RunKey;
  readonly memeIndex: number;
  readonly privateText: readonly string[];
  readonly cost: number;
  readonly openCost: number;
  removed: boolean;
};

function makeModel(seed: number) {
  const rand = mulberry32(seed);
  const privateFolder = testFolder("remove-model-");
  const studio = skeleton({
    privateFolder,
    initialNow: Date.UTC(2026, 11, 15, 10, 0, 0),
  });
  const tries: ModelTry[] = [];
  return {
    rand,
    privateFolder,
    studio,
    tries,
    catalogue: new Catalogue(join(studio.stateRoot, "catalogue")),
    pick: <const T>(items: readonly [T, ...T[]]): T =>
      items[Math.floor(rand() * items.length)] ?? items[0],
  };
}

type Model = ReturnType<typeof makeModel>;

function runKey(text: string): RunKey {
  const parsed = RunKey.parse(text);
  if (!parsed.ok) throw new Error(parsed.cause);
  return parsed.value;
}

function activeRecord({ catalogue }: Model, key: RunKey) {
  const found = catalogue.run(key);
  if (found.kind !== "found" || found.value.kind !== "active")
    throw new Error(`Run ${key.text} is not active.`);
  return found.value;
}

async function addDrawnTry(
  model: Model,
  memeIndex: number,
  first: RunKey | null,
): Promise<RunKey> {
  const { studio, rand, tries } = model;
  const name = `${String(memeIndex)}_${String(tries.length)}`;
  const caption = `ModelCaption_${name}_${String(Math.floor(rand() * 9999))}`;
  const scene = `ModelScene_${name}_${String(Math.floor(rand() * 9999))}`;
  const words = `ModelWords_${name}`;
  const planned = await planMeme(
    studio,
    { ...madeUpConcept, caption, scene },
    first === null ? [] : ["--try-again", first.text],
  );
  const made = await studio.run(planned.yes);
  expect(made.causeCode, made.message).toBe("SUCCESS_COMPLETED");
  const key = runKey(planned.run);
  if (rand() < 0.6) {
    const promoted = await planPromoteMeme(studio, `art-${key.text}`);
    const final = await studio.run(promoted.yes);
    expect(final.causeCode, final.message).toBe("SUCCESS_COMPLETED");
    await addReaction(studio, key.text, [
      "--from",
      "recipient",
      "--as",
      "loved",
      "--words",
      words,
    ]);
  }
  const cost = activeRecord(model, key).spending?.settleCost ?? 0;
  tries.push({
    key,
    memeIndex,
    privateText: [caption, scene, words],
    cost,
    openCost: cost,
    removed: false,
  });
  return key;
}

async function addStoppedTry(
  model: Model,
  memeIndex: number,
  first: RunKey | null,
): Promise<RunKey> {
  const { catalogue, tries } = model;
  const count = tries.filter((entry) => entry.memeIndex === memeIndex).length;
  const key = runKey(
    first === null
      ? `run-model-${String(memeIndex)}`
      : `${first.text}-try-${String(count + 1)}`,
  );
  const requestSha256 = `${String(memeIndex)}${String(count)}`.padEnd(64, "a");
  const ending = model.pick(["blocked", "failed", null] as const);
  await catalogue.writeRun({
    kind: "active",
    run: key,
    requestSha256,
    askedBy: model.pick(["sam", "alex"]),
    imageStudio: { kind: "studio", studio: "fake-image-studio" },
    spending: {
      order: 100 + tries.length,
      day: "2026-12-15",
      month: "2026-12",
      reserveCost: 70_000,
      settleCost: ending === null ? null : 70_000,
      ending,
      causeCode: ending === "failed" ? "DOMAIN_STEP_FAILED" : null,
    },
  });
  tries.push({
    key,
    memeIndex,
    privateText: [requestSha256],
    cost: ending === null ? 0 : 70_000,
    openCost: 70_000,
    removed: false,
  });
  return key;
}

async function addMeme(model: Model, memeIndex: number): Promise<void> {
  const count = 1 + Math.floor(model.rand() * 3);
  let first: RunKey | null = null;
  for (let index = 0; index < count; index += 1) {
    const add = model.rand() < 0.7 ? addDrawnTry : addStoppedTry;
    const key: RunKey = await add(model, memeIndex, first);
    first ??= key;
  }
}

function filesOfOthers(model: Model, chosen: readonly ModelTry[]) {
  const roots = [model.catalogue.root, model.privateFolder];
  const others = model.tries.filter(
    (entry) => !entry.removed && !chosen.includes(entry),
  );
  const names = new Set(
    others.flatMap(({ key }) => [key.text, `art-${key.text}`]),
  );
  return roots.map((root) =>
    [...snapshotTree(root)].filter(([path]) =>
      names.has(basename(path).split(".")[0] ?? ""),
    ),
  );
}

async function stopPartWay(
  model: Model,
  yes: readonly string[],
): Promise<void> {
  const { keep, imageStudio } = model.studio.fakes;
  const problem = { cause: "Made-up trouble", repair: "Wait a minute." };
  if (model.rand() < 0.3) keep.binRefusal = problem;
  let studioRunsLeft = Math.floor(model.rand() * 3);
  imageStudio.onRemove = () => {
    if (studioRunsLeft === 0)
      imageStudio.removeAnswer = {
        kind: "refused",
        path: "made-up-path",
        ...problem,
      };
    studioRunsLeft -= 1;
  };
  await model.studio.run(yes);
  keep.binRefusal = null;
  imageStudio.onRemove = undefined;
  imageStudio.removeAnswer = undefined;
}

async function removeAndCompare(
  model: Model,
  memeIndex: number,
  onlyThisTry: boolean,
): Promise<void> {
  const { studio, tries, catalogue } = model;
  const meme = tries.filter((entry) => entry.memeIndex === memeIndex);
  const remaining = meme.filter((entry) => !entry.removed);
  const target = remaining[0];
  if (target === undefined) return;
  const chosen = onlyThisTry ? [target] : remaining;
  const others = filesOfOthers(model, chosen);
  const planned = await planRemove(studio, target.key.text, onlyThisTry);
  if (model.rand() < 0.7) await stopPartWay(model, planned.yes);
  const done = await studio.run(planned.yes);
  expect(done.outcome, done.message).toBe("success");
  for (const entry of chosen) {
    entry.removed = true;
    const saved = catalogue.run(entry.key);
    expect(saved.kind === "found" ? saved.value.kind : saved.kind).toBe("left");
  }
  expect(
    scanTreeForMarkers(
      [studio.stateRoot, model.privateFolder],
      chosen.flatMap((entry) => entry.privateText),
    ),
  ).toEqual([]);
  expect(filesOfOthers(model, chosen)).toEqual(others);
  const spending = await studio.run(["spending", "show"]);
  expect(Reflect.get(Object(spending.data), "totalUsCents")).toBe(
    tries.reduce(
      (sum, entry) => sum + (entry.removed ? entry.cost : entry.openCost),
      0,
    ) / 10_000,
  );
}

describe("meme remove generated model test", () => {
  const firstSeed = Number(process.env.SEED ?? "20261230");
  for (let offset = 0; offset < 8; offset += 1) {
    const seed = firstSeed + offset;
    test(`made-up memes with SEED=${String(seed)}: each removal clears its own words, keeps the totals and leaves the rest alone`, async () => {
      const model = makeModel(seed);
      await setTestSpendingCap(model.studio.stateRoot, "50.00");
      for (const memeIndex of [0, 1, 2]) await addMeme(model, memeIndex);
      await removeAndCompare(model, 0, true);
      await removeAndCompare(model, 1, false);
      await removeAndCompare(model, 0, false);
      const report = await model.studio.run(["state", "report"]);
      expect(Reflect.get(Object(report.data), "unreadable")).toEqual([]);
      rmSync(model.studio.home, { recursive: true, force: true });
      rmSync(model.privateFolder, { recursive: true, force: true });
    });
  }
});
