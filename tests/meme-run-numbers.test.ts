import { expect, test } from "bun:test";
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  fieldIn,
  madeUpConcept,
  planMeme,
  promoteMeme,
  setTestSpendingCap,
  stringListIn,
  textIn,
} from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";

type PlannedTry = {
  readonly memeIndex: number;
  readonly number: number;
  readonly run: string;
  readonly yes: readonly string[];
  readonly fingerprint: string;
};

type TryModel = {
  readonly number: number;
  readonly run: string;
  readonly fingerprint: string;
  runRecord: "present" | "damaged" | "missing";
  artifactRecord: "present" | "missing";
  stage: "preview" | "final";
};

type PropertyState = {
  readonly seed: number;
  readonly next: () => number;
  readonly studio: ReturnType<typeof skeleton>;
  readonly catalogueRoot: string;
  readonly memes: TryModel[][];
  readonly pendingPlans: PlannedTry[];
  readonly byRun: Map<string, TryModel>;
  readonly knownRuns: Set<string>;
  readonly savedPictures: Map<string, Uint8Array>;
};

function makeRng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

function pick<T>(next: () => number, items: readonly T[]): T | undefined {
  if (items.length === 0) return undefined;
  return items[Math.floor(next() * items.length)];
}

function filesOfRun(
  catalogueRoot: string,
  run: string,
): ReadonlyMap<string, Buffer> {
  const result = new Map<string, Buffer>();
  const runFile = join(catalogueRoot, "runs", `${run}.json`);
  if (existsSync(runFile)) result.set(runFile, readFileSync(runFile));
  const conceptFile = join(catalogueRoot, "concepts", `art-${run}.json`);
  if (existsSync(conceptFile))
    result.set(conceptFile, readFileSync(conceptFile));
  const artifactsDir = join(catalogueRoot, "artifacts");
  if (existsSync(artifactsDir)) {
    const prefix = `art-${run}.`;
    for (const name of readdirSync(artifactsDir)) {
      if (name.startsWith(prefix)) {
        const full = join(artifactsDir, name);
        result.set(full, readFileSync(full));
      }
    }
  }
  return result;
}

function snapshotAllRuns(
  catalogueRoot: string,
  runs: readonly string[],
): ReadonlyMap<string, ReadonlyMap<string, Buffer>> {
  const all = new Map<string, ReadonlyMap<string, Buffer>>();
  for (const run of runs) all.set(run, filesOfRun(catalogueRoot, run));
  return all;
}

function assertOtherTriesUntouched(
  catalogueRoot: string,
  before: ReadonlyMap<string, ReadonlyMap<string, Buffer>>,
  changedRun: string,
  seed: number,
  step: number,
): void {
  for (const [run, filesBefore] of before) {
    if (run === changedRun) continue;
    const filesAfter = filesOfRun(catalogueRoot, run);
    expect(
      [...filesAfter.keys()].toSorted(),
      `seed=${String(seed)} step=${String(step)} run=${run} file list`,
    ).toEqual([...filesBefore.keys()].toSorted());
    for (const [path, bytes] of filesBefore) {
      expect(
        filesAfter.get(path),
        `seed=${String(seed)} step=${String(step)} path=${path}`,
      ).toEqual(bytes);
    }
  }
}

function assertSavedPicturesUnchanged(
  savedPictures: ReadonlyMap<string, Uint8Array>,
  seed: number,
  step: number,
): void {
  for (const [path, bytes] of savedPictures) {
    expect(
      existsSync(path),
      `seed=${String(seed)} step=${String(step)} saved picture exists ${path}`,
    ).toBe(true);
    expect<Uint8Array>(
      new Uint8Array(readFileSync(path)),
      `seed=${String(seed)} step=${String(step)} saved picture bytes ${path}`,
    ).toEqual(bytes);
  }
}

async function stepPlan(state: PropertyState, step: number): Promise<string> {
  const memeIndex = Math.floor(state.next() * 2);
  const tries = state.memes[memeIndex] ?? [];
  if (tries.length >= 5) return "";
  const from = pick(
    state.next,
    tries.filter((entry) => entry.runRecord === "present"),
  );
  if (from === undefined) return "";
  const conceptPath = join(
    state.studio.home,
    `c-${String(memeIndex)}-${String(step)}.json`,
  );
  writeFileSync(
    conceptPath,
    JSON.stringify({
      ...madeUpConcept,
      caption: `Meme ${String(memeIndex)} step ${String(step)}`,
    }),
  );
  const planned = await state.studio.run([
    "meme",
    "make",
    "plan",
    "--concept",
    conceptPath,
    "--try-again",
    from.run,
  ]);
  expect(
    planned.causeCode,
    `seed=${String(state.seed)} step=${String(step)} ${planned.message}`,
  ).toBe("SUCCESS_UNCHANGED");
  const tryAgain = fieldIn(planned.data, "tryAgain");
  state.pendingPlans.push({
    memeIndex,
    number: Number(fieldIn(tryAgain, "number")),
    run: textIn(planned.data, "run"),
    yes: stringListIn(planned.data, "yesCommand"),
    fingerprint: textIn(planned.data, "fingerprint"),
  });
  return "";
}

function expectedYesCause(
  state: PropertyState,
  entry: TryModel | undefined,
  planned: PlannedTry,
):
  | "SUCCESS_COMPLETED"
  | "DOMAIN_STATE_UNREADABLE"
  | "DOMAIN_RUN_USED"
  | "DOMAIN_SPENDING_UNREADABLE" {
  if (entry === undefined) {
    const anyRunDamaged = [...state.byRun.values()].some(
      (item) => item.runRecord !== "present",
    );
    return anyRunDamaged ? "DOMAIN_SPENDING_UNREADABLE" : "SUCCESS_COMPLETED";
  }
  if (entry.runRecord === "damaged") return "DOMAIN_STATE_UNREADABLE";
  if (entry.runRecord === "missing") return "DOMAIN_RUN_USED";
  if (planned.fingerprint !== entry.fingerprint) return "DOMAIN_RUN_USED";
  if (entry.artifactRecord === "present") return "DOMAIN_RUN_USED";
  return "SUCCESS_COMPLETED";
}

async function stepYes(state: PropertyState, step: number): Promise<string> {
  const planned = pick(state.next, state.pendingPlans);
  if (planned === undefined) return "";
  const entry = state.byRun.get(planned.run);
  const expected = expectedYesCause(state, entry, planned);
  const res = await state.studio.run(planned.yes);
  const tag = `seed=${String(state.seed)} step=${String(step)} run=${planned.run} ${res.message}`;
  expect(res.causeCode, tag).toBe(expected);
  if (expected !== "SUCCESS_COMPLETED") return "";
  const previewPath = join(
    state.catalogueRoot,
    "artifacts",
    `art-${planned.run}.preview.png`,
  );
  if (!state.savedPictures.has(previewPath)) {
    state.savedPictures.set(
      previewPath,
      new Uint8Array(readFileSync(previewPath)),
    );
  }
  if (entry === undefined) {
    const created: TryModel = {
      number: planned.number,
      run: planned.run,
      fingerprint: planned.fingerprint,
      runRecord: "present",
      artifactRecord: "present",
      stage: "preview",
    };
    state.knownRuns.add(planned.run);
    state.byRun.set(planned.run, created);
    state.memes[planned.memeIndex]?.push(created);
  } else {
    entry.artifactRecord = "present";
  }
  return planned.run;
}

function stepDamage(state: PropertyState): string {
  const chosen = pick(
    state.next,
    state.memes
      .flat()
      .filter(
        (entry) =>
          entry.number > 1 &&
          (entry.runRecord === "present" || entry.artifactRecord === "present"),
      ),
  );
  if (chosen === undefined) return "";
  const runFile = join(state.catalogueRoot, "runs", `${chosen.run}.json`);
  const artFile = join(
    state.catalogueRoot,
    "artifacts",
    `art-${chosen.run}.json`,
  );
  const mode = Math.floor(state.next() * 4);
  if (mode === 0) {
    writeFileSync(runFile, "{ damaged");
    chosen.runRecord = "damaged";
  } else if (mode === 1) {
    if (existsSync(runFile)) rmSync(runFile);
    chosen.runRecord = "missing";
  } else if (mode === 2) {
    if (existsSync(artFile)) rmSync(artFile);
    chosen.artifactRecord = "missing";
  } else {
    if (existsSync(runFile)) rmSync(runFile);
    if (existsSync(artFile)) rmSync(artFile);
    chosen.runRecord = "missing";
    chosen.artifactRecord = "missing";
  }
  return chosen.run;
}

async function stepApprove(
  state: PropertyState,
  step: number,
): Promise<string> {
  const chosen = pick(
    state.next,
    state.memes
      .flat()
      .filter(
        (entry) =>
          entry.stage === "preview" &&
          entry.runRecord === "present" &&
          entry.artifactRecord === "present",
      ),
  );
  if (chosen === undefined) return "";
  const promoted = await promoteMeme(state.studio, `art-${chosen.run}`);
  expect(
    promoted.causeCode,
    `seed=${String(state.seed)} step=${String(step)} ${promoted.message}`,
  ).toBe("SUCCESS_COMPLETED");
  chosen.stage = "final";
  const finalPath = join(
    state.catalogueRoot,
    "artifacts",
    `art-${chosen.run}.final.png`,
  );
  if (!state.savedPictures.has(finalPath)) {
    state.savedPictures.set(finalPath, new Uint8Array(readFileSync(finalPath)));
  }
  return chosen.run;
}

async function runRandomStep(
  state: PropertyState,
  step: number,
): Promise<string> {
  const action = Math.floor(state.next() * 4);
  if (action === 0) return stepPlan(state, step);
  if (action === 1) return stepYes(state, step);
  if (action === 2) return stepDamage(state);
  return stepApprove(state, step);
}

async function runSeed(seed: number): Promise<void> {
  const studio = skeleton();
  await setTestSpendingCap(studio.stateRoot);
  const state: PropertyState = {
    seed,
    next: makeRng(seed),
    studio,
    catalogueRoot: join(studio.stateRoot, "catalogue"),
    memes: [[], []],
    pendingPlans: [],
    byRun: new Map(),
    knownRuns: new Set(),
    savedPictures: new Map(),
  };

  for (let memeIndex = 0; memeIndex < 2; memeIndex += 1) {
    const p1 = await planMeme(studio, {
      ...madeUpConcept,
      caption: `Meme ${String(memeIndex)} try 1`,
    });
    const made = await studio.run(p1.yes);
    expect(made.causeCode, `seed=${String(seed)} init ${made.message}`).toBe(
      "SUCCESS_COMPLETED",
    );
    const previewPath = join(
      state.catalogueRoot,
      "artifacts",
      `art-${p1.run}.preview.png`,
    );
    state.savedPictures.set(
      previewPath,
      new Uint8Array(readFileSync(previewPath)),
    );
    const model: TryModel = {
      number: 1,
      run: p1.run,
      fingerprint: p1.fingerprint,
      runRecord: "present",
      artifactRecord: "present",
      stage: "preview",
    };
    state.knownRuns.add(p1.run);
    state.byRun.set(p1.run, model);
    state.memes[memeIndex]?.push(model);
  }

  for (let step = 0; step < 28; step += 1) {
    const before = snapshotAllRuns(state.catalogueRoot, [...state.knownRuns]);
    const changedRun = await runRandomStep(state, step);
    assertOtherTriesUntouched(
      state.catalogueRoot,
      before,
      changedRun,
      seed,
      step,
    );
    assertSavedPicturesUnchanged(state.savedPictures, seed, step);
  }

  for (const tries of state.memes) {
    const numbers = tries.map((entry) => entry.number);
    expect(new Set(numbers).size, `seed=${String(seed)} unique numbers`).toBe(
      numbers.length,
    );
  }
}

test("generated property test: 25 seeds of plan, yes, damage and approve keep every saved picture and other try unchanged", async () => {
  for (let seed = 1; seed <= 25; seed += 1) {
    await runSeed(seed);
  }
}, 20_000);
