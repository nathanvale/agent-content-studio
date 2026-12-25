import { expect, test } from "bun:test";
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { madeUpConcept, planMeme, promoteMeme } from "./support/meme.ts";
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
  status: "preview" | "final" | "damaged";
};

type PropertyState = {
  readonly seed: number;
  readonly next: () => number;
  readonly studio: ReturnType<typeof skeleton>;
  readonly catalogueRoot: string;
  readonly memes: TryModel[][];
  readonly pendingPlans: PlannedTry[];
  readonly requestByRun: Map<string, string>;
  readonly knownRuns: Set<string>;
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

async function stepPlan(state: PropertyState, step: number): Promise<string> {
  const memeIndex = Math.floor(state.next() * 2);
  const tries = state.memes[memeIndex] ?? [];
  if (tries.length >= 5) return "";
  const from = pick(
    state.next,
    tries.filter((entry) => entry.status !== "damaged"),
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
  expect(planned.causeCode, planned.message).toBe("SUCCESS_UNCHANGED");
  const tryAgain: unknown = Reflect.get(Object(planned.data), "tryAgain");
  const yesRaw: unknown = Reflect.get(Object(planned.data), "yesCommand");
  if (!Array.isArray(yesRaw)) throw new Error("Expected yesCommand array.");
  state.pendingPlans.push({
    memeIndex,
    number: Number(Reflect.get(Object(tryAgain), "number")),
    run: String(Reflect.get(Object(planned.data), "run")),
    yes: yesRaw.map(String),
    fingerprint: String(Reflect.get(Object(planned.data), "fingerprint")),
  });
  return "";
}

async function stepYes(state: PropertyState, step: number): Promise<string> {
  const planned = pick(state.next, state.pendingPlans);
  if (planned === undefined) return "";
  const existing = state.requestByRun.get(planned.run);
  const res = await state.studio.run(planned.yes);
  const tag = `seed=${String(state.seed)} step=${String(step)} ${res.message}`;
  if (existing !== undefined) {
    expect(res.causeCode, tag).toBe("DOMAIN_RUN_USED");
    return "";
  }
  expect(res.causeCode, tag).toBe("SUCCESS_COMPLETED");
  state.knownRuns.add(planned.run);
  state.requestByRun.set(planned.run, planned.fingerprint);
  state.memes[planned.memeIndex]?.push({
    number: planned.number,
    run: planned.run,
    fingerprint: planned.fingerprint,
    status: "preview",
  });
  return planned.run;
}

function stepDamage(state: PropertyState): string {
  const chosen = pick(
    state.next,
    state.memes
      .flat()
      .filter((entry) => entry.number > 1 && entry.status === "preview"),
  );
  if (chosen === undefined) return "";
  const runFile = join(state.catalogueRoot, "runs", `${chosen.run}.json`);
  if (state.next() < 0.5) writeFileSync(runFile, "{ damaged");
  else if (existsSync(runFile)) rmSync(runFile);
  chosen.status = "damaged";
  return chosen.run;
}

async function stepApprove(
  state: PropertyState,
  step: number,
): Promise<string> {
  const chosen = pick(
    state.next,
    state.memes.flat().filter((entry) => entry.status === "preview"),
  );
  if (chosen === undefined) return "";
  const promoted = await promoteMeme(state.studio, `art-${chosen.run}`);
  expect(
    promoted.causeCode,
    `seed=${String(state.seed)} step=${String(step)} ${promoted.message}`,
  ).toBe("SUCCESS_COMPLETED");
  chosen.status = "final";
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

test("generated property test: random plan, yes, save, damage, approve over 2 memes and up to 5 tries preserves every other try by bytes and never assigns one number to two requests", async () => {
  const seed = 20261225;
  process.stdout.write(`meme-try-property seed=${String(seed)}\n`);
  const studio = skeleton();
  const state: PropertyState = {
    seed,
    next: makeRng(seed),
    studio,
    catalogueRoot: join(studio.stateRoot, "catalogue"),
    memes: [[], []],
    pendingPlans: [],
    requestByRun: new Map(),
    knownRuns: new Set(),
  };

  for (let memeIndex = 0; memeIndex < 2; memeIndex += 1) {
    const p1 = await planMeme(studio, {
      ...madeUpConcept,
      caption: `Meme ${String(memeIndex)} try 1`,
    });
    const made = await studio.run(p1.yes);
    expect(made.causeCode, made.message).toBe("SUCCESS_COMPLETED");
    state.knownRuns.add(p1.run);
    state.requestByRun.set(p1.run, p1.fingerprint);
    state.memes[memeIndex]?.push({
      number: 1,
      run: p1.run,
      fingerprint: p1.fingerprint,
      status: "preview",
    });
  }

  for (let step = 0; step < 30; step += 1) {
    const before = snapshotAllRuns(state.catalogueRoot, [...state.knownRuns]);
    const changedRun = await runRandomStep(state, step);
    assertOtherTriesUntouched(
      state.catalogueRoot,
      before,
      changedRun,
      seed,
      step,
    );
  }

  for (const tries of state.memes) {
    const numbers = tries.map((entry) => entry.number);
    expect(new Set(numbers).size, `seed=${String(seed)} unique numbers`).toBe(
      numbers.length,
    );
  }
});
