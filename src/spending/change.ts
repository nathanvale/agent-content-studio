import {
  refusedSpending,
  withSpendingLock,
  writeSpendingRecord,
} from "./lock.ts";
import type { SpendingResult } from "./lock.ts";
import type { SpendingRecord } from "./record.ts";
import { decideLimitState } from "./rules.ts";
import type { SpendingClock, SpendingResetRun } from "./rules.ts";
import {
  buildRunsList,
  readSpendingState,
  type SpendingCatalogue,
  type SpendingRunRecord,
} from "./store.ts";

export function changeSpendingCap<R extends SpendingRunRecord>(input: {
  readonly catalogue: SpendingCatalogue<R>;
  readonly clock: SpendingClock;
  readonly signal: AbortSignal;
  readonly newCap: number;
  readonly oldCap: number | null;
}): Promise<
  SpendingResult<{ readonly oldCap: number | null; readonly newCap: number }>
> {
  return withSpendingLock(
    input.catalogue.root,
    input.clock,
    input.signal,
    async (lock) => {
      const loaded = await readSpendingState(input.catalogue, true);
      if (!loaded.ok) return loaded;
      const currentCap = loaded.value.record?.cap ?? null;
      if (currentCap !== input.oldCap)
        return refusedSpending(
          "The monthly spending cap changed before this command ran. Run spending cap plan --usd <amount> for a fresh yes.",
        );
      const base: SpendingRecord = loaded.value.record ?? {
        version: 1,
        cap: null,
        capChanges: [],
        resets: [],
        nextCount: loaded.value.nextCount,
        runs: [],
      };
      const next: SpendingRecord = {
        ...base,
        cap: input.newCap,
        capChanges: [
          ...base.capChanges,
          { at: input.clock.now(), oldCap: currentCap, newCap: input.newCap },
        ],
        nextCount: loaded.value.nextCount,
        runs: buildRunsList(loaded.value.runs),
      };
      const written = writeSpendingRecord(input.catalogue.root, next, lock);
      return written.ok
        ? { ok: true, value: { oldCap: currentCap, newCap: input.newCap } }
        : written;
    },
  );
}

export function resetSpending<R extends SpendingRunRecord>(input: {
  readonly catalogue: SpendingCatalogue<R>;
  readonly clock: SpendingClock;
  readonly signal: AbortSignal;
  readonly runs: readonly string[];
}): Promise<
  SpendingResult<{
    readonly fromCount: number;
    readonly runs: readonly SpendingResetRun[];
  }>
> {
  return withSpendingLock(
    input.catalogue.root,
    input.clock,
    input.signal,
    async (lock) => {
      const loaded = await readSpendingState(input.catalogue, false);
      if (!loaded.ok) return loaded;
      const base = loaded.value.record;
      if (base === null)
        return refusedSpending(
          "Pictures are not stopped, so no reset is needed.",
        );
      const mode = decideLimitState(base.resets, loaded.value.spendingRuns);
      if (mode.kind !== "reset")
        return refusedSpending(
          "Pictures are not stopped, so no reset is needed.",
        );
      const currentRuns = mode.runs.map((entry) => entry.run);
      const matches =
        currentRuns.length === input.runs.length &&
        currentRuns.every((name, idx) => name === input.runs[idx]);
      if (!matches)
        return refusedSpending(
          "The stopped Runs changed before this command ran. Run spending reset plan for a fresh yes.",
        );
      const fromCount = loaded.value.nextCount;
      const next: SpendingRecord = {
        ...base,
        resets: [
          ...base.resets,
          { at: input.clock.now(), fromCount, runs: currentRuns },
        ],
        nextCount: fromCount,
        runs: buildRunsList(loaded.value.runs),
      };
      const written = writeSpendingRecord(input.catalogue.root, next, lock);
      return written.ok
        ? { ok: true, value: { fromCount, runs: mode.runs } }
        : written;
    },
  );
}
