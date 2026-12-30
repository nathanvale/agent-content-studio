import type { RunKey } from "../artifact/rules.ts";
import {
  refusedSpending,
  unreadableSpending,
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

type RecordChange = (write: () => Promise<void>) => Promise<void>;

const writeOnly: RecordChange = (write) => write();

async function saveChange(
  recordChange: RecordChange | undefined,
  write: () => SpendingResult<true>,
): Promise<void> {
  await (recordChange ?? writeOnly)(() => {
    const written = write();
    return written.ok
      ? Promise.resolve()
      : Promise.reject(new Error(written.message));
  });
}

export function changeSpendingCap<R extends SpendingRunRecord>(input: {
  readonly catalogue: SpendingCatalogue<R>;
  readonly clock: SpendingClock;
  readonly signal: AbortSignal;
  readonly recordChange?: RecordChange;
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
        nextOrder: loaded.value.nextOrder,
        runs: [],
      };
      const next: SpendingRecord = {
        ...base,
        cap: input.newCap,
        capChanges: [
          ...base.capChanges,
          { at: input.clock.now(), oldCap: currentCap, newCap: input.newCap },
        ],
        nextOrder: loaded.value.nextOrder,
        runs: buildRunsList(loaded.value.runs),
      };
      await saveChange(input.recordChange, () =>
        writeSpendingRecord(input.catalogue.root, next, lock),
      );
      return {
        ok: true,
        value: { oldCap: currentCap, newCap: input.newCap },
      };
    },
  );
}

export function resetSpending<R extends SpendingRunRecord>(input: {
  readonly catalogue: SpendingCatalogue<R>;
  readonly clock: SpendingClock;
  readonly signal: AbortSignal;
  readonly recordChange?: RecordChange;
  readonly runs: readonly string[];
  readonly notFinished?: boolean;
}): Promise<
  SpendingResult<{
    readonly fromOrder: number;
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
      const toReset =
        mode.kind === "reset"
          ? mode.runs
          : mode.kind === "one" && mode.openRun !== null
            ? [mode.openRun]
            : [];
      if (toReset.length === 0)
        return refusedSpending(
          "Pictures are not stopped, so no reset is needed.",
        );
      const currentRuns = toReset.map((entry) => entry.run);
      const matches =
        (mode.kind === "one") === (input.notFinished ?? false) &&
        currentRuns.length === input.runs.length &&
        currentRuns.every((name, idx) => name === input.runs[idx]);
      if (!matches)
        return refusedSpending(
          "The stopped Runs changed before this command ran. Run spending reset plan for a fresh yes.",
        );
      const fromOrder = loaded.value.nextOrder;
      const next: SpendingRecord = {
        ...base,
        resets: [
          ...base.resets,
          { at: input.clock.now(), fromOrder, runs: currentRuns },
        ],
        nextOrder: fromOrder,
        runs: buildRunsList(loaded.value.runs),
      };
      await saveChange(input.recordChange, () =>
        writeSpendingRecord(input.catalogue.root, next, lock),
      );
      return { ok: true, value: { fromOrder, runs: toReset } };
    },
  );
}

export function changeRunWithSpendingLock<R extends SpendingRunRecord>(input: {
  readonly catalogue: SpendingCatalogue<R>;
  readonly clock: SpendingClock;
  readonly signal: AbortSignal;
  readonly run: RunKey;
  readonly change: (latest: R) => R;
}): Promise<SpendingResult<true>> {
  const { catalogue, run } = input;
  return withSpendingLock(
    catalogue.root,
    input.clock,
    input.signal,
    async (lock) => {
      if (!lock.stillHeld())
        return {
          ok: false,
          causeCode: "DOMAIN_CHANGE_HELD",
          message:
            "Spending lock was lost before writing the Run record. Run this command again.",
        };
      const latest = catalogue.run(run);
      if (latest.kind !== "found")
        return unreadableSpending(
          latest.kind === "unreadable"
            ? latest.reason
            : `Run record catalogue/runs/${run.text}.json is missing.`,
        );
      try {
        await catalogue.writeRun(input.change(latest.value));
        return { ok: true, value: true };
      } catch (error) {
        const cause = error instanceof Error ? error.message : String(error);
        return unreadableSpending(
          `The Run record could not be written under the spending lock: ${cause}`,
        );
      }
    },
  );
}
