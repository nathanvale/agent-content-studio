import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { RunKey } from "../src/artifact/rules.ts";
import { Catalogue } from "../src/catalogue/catalogue.ts";
import type { RunRecord } from "../src/catalogue/run-record.ts";
import { changeSpendingCap, resetSpending } from "../src/spending/change.ts";
import { parseCapCost } from "../src/spending/cost.ts";
import {
  readSpendingMonth,
  reserveSpending,
  settleSpending,
} from "../src/spending/store.ts";
import { testFolder } from "./support/test-folder.ts";

class CrashAfterRunWriteCatalogue extends Catalogue {
  crashOnce = false;
  override async writeRun(record: RunRecord): Promise<void> {
    await super.writeRun(record);
    if (this.crashOnce) {
      this.crashOnce = false;
      throw new Error("simulated crash between writes");
    }
  }
}

type ModelRun = {
  askedBy: string;
  order: number;
  day: string;
  month: string;
  reserved: number;
  settled: number | null;
  ending: "done" | "blocked" | "failed" | "in-doubt" | "not-sent" | null;
};

type ModelState = {
  readonly catalogue: CrashAfterRunWriteCatalogue;
  readonly timeZone: string;
  nowMs: number;
  readonly runs: Map<string, ModelRun>;
  cap: number | null;
  nextOrder: number;
  resetFrom: number;
  hadReset: boolean;
  runCounter: number;
  rng: number;
  readonly clockMoves: boolean;
  dayRefusals: number;
};

function nextInt(state: ModelState, max: number): number {
  state.rng = (Math.imul(1664525, state.rng) + 1013904223) >>> 0;
  return state.rng % max;
}

function modelClock(state: ModelState) {
  return {
    now: () => state.nowMs,
    wait: (ms: number) => {
      state.nowMs += ms;
      return Promise.resolve();
    },
    timeZone: state.timeZone,
  };
}

function localDayOf(ms: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(ms));
  const y = parts.find((p) => p.type === "year")?.value ?? "";
  const m = parts.find((p) => p.type === "month")?.value ?? "";
  const d = parts.find((p) => p.type === "day")?.value ?? "";
  return { day: `${y}-${m}-${d}`, month: `${y}-${m}` };
}

type StopAcc = {
  mode: "normal" | "trial" | "stopped";
  failures: string[];
  openTrial: string | null;
};

function applyModelRunToStop(acc: StopAcc, name: string, r: ModelRun): void {
  if (r.ending === "not-sent" || r.ending === "blocked") return;
  if (r.ending === null) {
    if (acc.mode === "trial") acc.openTrial = name;
    return;
  }
  if (r.ending === "done") {
    acc.mode = "normal";
    acc.failures = [];
    acc.openTrial = null;
    return;
  }
  if (acc.mode === "trial") {
    acc.mode = "stopped";
    acc.failures = [name];
    acc.openTrial = null;
  } else if (acc.mode === "normal") {
    acc.failures.push(name);
    if (acc.failures.length >= 3) acc.mode = "stopped";
  }
}

function modelStopState(state: ModelState) {
  const ordered = [...state.runs.entries()]
    .filter(([, r]) => r.order >= state.resetFrom)
    .sort((a, b) => a[1].order - b[1].order);
  const acc: StopAcc = {
    mode: state.hadReset ? "trial" : "normal",
    failures: [],
    openTrial: null,
  };
  for (const [name, r] of ordered) applyModelRunToStop(acc, name, r);
  return acc;
}

function makeRunKey(name: string): RunKey {
  const parsed = RunKey.parse(name);
  if (!parsed.ok) throw new Error(`Bad run key ${name}`);
  return parsed.value;
}

function modelTotals(state: ModelState, day: string, month: string) {
  let spent = 0;
  let held = 0;
  let dayCount = 0;
  for (const r of state.runs.values()) {
    if (r.ending === "not-sent") continue;
    if (r.day === day) dayCount += 1;
    if (r.month !== month) continue;
    if (r.ending === null) held += r.reserved;
    else spent += r.settled ?? 0;
  }
  return { spent, held, total: spent + held, dayCount };
}

async function stepCap(state: ModelState): Promise<void> {
  const usd = state.clockMoves && nextInt(state, 5) === 0 ? "0.25" : "2.00";
  const parsed = parseCapCost(usd);
  if (!parsed.ok) throw new Error("bad usd");
  const res = await changeSpendingCap({
    catalogue: state.catalogue,
    clock: modelClock(state),
    signal: new AbortController().signal,
    newCap: parsed.value,
    oldCap: state.cap,
  });
  expect(res.ok).toBe(true);
  state.cap = parsed.value;
}

async function stepReset(state: ModelState): Promise<void> {
  const stop = modelStopState(state);
  if (stop.mode !== "stopped") return;
  const resetRes = await resetSpending({
    catalogue: state.catalogue,
    clock: modelClock(state),
    signal: new AbortController().signal,
    runs: stop.failures,
  });
  expect(resetRes.ok).toBe(true);
  state.resetFrom = state.nextOrder;
  state.hadReset = true;
}

const labels = ["me", "sam", "alex"] as const;

async function pickRunForReserve(state: ModelState) {
  if (state.runs.size > 0 && nextInt(state, 4) === 0) {
    const reuse = [...state.runs.keys()][nextInt(state, state.runs.size)];
    if (reuse !== undefined)
      return {
        runName: reuse,
        askedBy: state.runs.get(reuse)?.askedBy ?? "me",
      };
  }
  state.runCounter += 1;
  const runName = `run-gen-${String(state.runCounter)}`;
  const askedBy = labels[nextInt(state, labels.length)] ?? "me";
  await state.catalogue.createRun({
    kind: "active",
    run: makeRunKey(runName),
    requestSha256: "a".repeat(64),
    askedBy,
    imageStudio: { kind: "studio", studio: "fake-image-studio" },
  });
  return { runName, askedBy };
}

function reserveAllowedInModel(
  state: ModelState,
  runName: string,
  cost: number,
  day: string,
  month: string,
): { readonly allowed: boolean; readonly isOpen: boolean } {
  const existing = state.runs.get(runName);
  const stop = modelStopState(state);
  const isOpen =
    existing !== undefined &&
    (existing.ending === null || existing.ending === "in-doubt");
  const canReopen = existing === undefined || existing.ending === "not-sent";
  const totals = modelTotals(state, day, month);
  const blockedByTrial =
    stop.mode === "trial" &&
    stop.openTrial !== null &&
    stop.openTrial !== runName;
  const allowed =
    state.cap !== null &&
    stop.mode !== "stopped" &&
    !blockedByTrial &&
    (isOpen ||
      (canReopen && totals.dayCount < 20 && totals.total + cost <= state.cap));
  return { allowed, isOpen };
}

async function runReserveAttempt(
  state: ModelState,
  runName: string,
  cost: number,
  shouldCrash: boolean,
) {
  let threw = false;
  let res: Awaited<ReturnType<typeof reserveSpending>> | undefined;
  if (shouldCrash) state.catalogue.crashOnce = true;
  try {
    res = await reserveSpending({
      catalogue: state.catalogue,
      clock: modelClock(state),
      signal: new AbortController().signal,
      run: makeRunKey(runName),
      cost,
    });
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === "simulated crash between writes"
    )
      threw = true;
    else throw error;
  } finally {
    state.catalogue.crashOnce = false;
  }
  return { threw, res };
}

async function stepReserve(state: ModelState): Promise<void> {
  const { runName, askedBy } = await pickRunForReserve(state);
  const cost = (nextInt(state, 6) + 1) * 10_000;
  const dropSecondWrite = nextInt(state, 6) === 0;
  const { day, month } = localDayOf(state.nowMs, state.timeZone);
  const { allowed, isOpen } = reserveAllowedInModel(
    state,
    runName,
    cost,
    day,
    month,
  );
  const { threw, res } = await runReserveAttempt(
    state,
    runName,
    cost,
    dropSecondWrite && allowed && !isOpen,
  );
  if (!allowed) {
    expect(threw).toBe(false);
    expect(res?.ok).toBe(false);
    if (res?.ok === false && res.message.includes("daily limit"))
      state.dayRefusals += 1;
    return;
  }
  if (isOpen) {
    expect(threw).toBe(false);
    expect(res?.ok).toBe(true);
    const open = state.runs.get(runName);
    if (open !== undefined && open.order < state.resetFrom) {
      open.order = state.nextOrder;
      state.nextOrder += 1;
    }
    return;
  }
  expect(dropSecondWrite ? threw : res?.ok).toBe(true);
  state.runs.set(runName, {
    askedBy,
    order: state.nextOrder,
    day,
    month,
    reserved: cost,
    settled: null,
    ending: null,
  });
  state.nextOrder += 1;
}

function randomSettleAnswer(pick: number) {
  if (pick === 0) return { kind: "done", realCost: 45_000 } as const;
  if (pick === 1) return { kind: "blocked" } as const;
  if (pick === 2)
    return {
      kind: "failed",
      sent: true,
      paid: "unknown",
      usageCost: null,
      causeCode: "err",
    } as const;
  if (pick === 3) return { kind: "in-doubt", causeCode: "doubt" } as const;
  return { kind: "not-sent", causeCode: "not-sent" } as const;
}

async function stepSettle(state: ModelState): Promise<void> {
  const candidates = [...state.runs.entries()];
  if (candidates.length === 0) return;
  const picked = candidates[nextInt(state, candidates.length)];
  if (picked === undefined) return;
  const [runName, existing] = picked;
  const answer = randomSettleAnswer(
    state.clockMoves ? nextInt(state, 5) : nextInt(state, 3),
  );
  const settled = await settleSpending({
    catalogue: state.catalogue,
    clock: modelClock(state),
    signal: new AbortController().signal,
    run: makeRunKey(runName),
    cost: existing.reserved,
    answer,
  });
  expect(settled.ok).toBe(true);
  const mutable =
    existing.ending === null ||
    (existing.ending === "in-doubt" &&
      (answer.kind === "done" ||
        answer.kind === "blocked" ||
        answer.kind === "failed"));
  if (!mutable) return;
  existing.ending = answer.kind;
  existing.settled =
    answer.kind === "done"
      ? answer.realCost
      : answer.kind === "not-sent"
        ? 0
        : existing.reserved;
}

describe("spending generated model test", () => {
  test.each([
    { seed: 20261230, clockMoves: true, steps: 160, reachesDayLimit: false },
    { seed: 20261231, clockMoves: false, steps: 260, reachesDayLimit: true },
  ])(
    "generated model test (seed=$seed, clock moves: $clockMoves): random reserves, settles, repeats, clock moves, cap changes, resets, and lost second writes",
    async ({ seed, clockMoves, steps, reachesDayLimit }) => {
      process.stdout.write(`spending generated test seed=${String(seed)}\n`);
      const root = testFolder("spend-gen-");
      const state: ModelState = {
        catalogue: new CrashAfterRunWriteCatalogue(join(root, "catalogue")),
        timeZone: "America/New_York",
        nowMs: Date.UTC(2026, 10, 30, 22, 0, 0),
        runs: new Map(),
        cap: null,
        nextOrder: 1,
        resetFrom: 1,
        hadReset: false,
        runCounter: 0,
        rng: seed >>> 0,
        clockMoves,
        dayRefusals: 0,
      };

      for (let step = 0; step < steps; step += 1) {
        const action = nextInt(state, 10);
        if (action === 0 || (step === 0 && state.cap === null))
          await stepCap(state);
        else if (action === 1 && state.clockMoves)
          state.nowMs += (nextInt(state, 18) + 1) * 3_600_000;
        else if (action === 2) await stepReset(state);
        else if (action >= 3 && action <= 6) await stepReserve(state);
        else await stepSettle(state);

        const { day, month } = localDayOf(state.nowMs, state.timeZone);
        const actual = await readSpendingMonth({
          catalogue: state.catalogue,
          clock: modelClock(state),
          month,
        });
        expect(actual.ok).toBe(true);
        if (actual.ok) {
          const expected = modelTotals(state, day, month);
          expect(actual.value.settleCost).toBe(expected.spent);
          expect(actual.value.reserveCost).toBe(expected.held);
          expect(actual.value.dayCount).toBe(expected.dayCount);
          expect(expected.dayCount).toBeLessThanOrEqual(20);
          expect(actual.value.resetRuns.length > 0).toBe(
            modelStopState(state).mode === "stopped",
          );
        }
      }
      if (reachesDayLimit) expect(state.dayRefusals).toBeGreaterThan(0);
    },
  );
});
