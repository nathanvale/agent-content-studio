import { RunKey } from "../artifact/rules.ts";
import {
  readSpendingRecord,
  refusedSpending,
  unreadableSpending,
  withSpendingLock,
  writeSpendingRecord,
} from "./lock.ts";
import type { SpendingResult } from "./lock.ts";
import type { SpendingRecord, SpendingRunEntry } from "./record.ts";
import {
  decideReserve,
  decideSettle,
  localDayMonth,
  monthTotalOf,
} from "./rules.ts";
import type {
  RunSpending,
  SpendingClock,
  SpendingMonthTotal,
  SpendingSettleAnswer,
} from "./rules.ts";

export type { SpendingErrorCode } from "./lock.ts";

export type SpendingRunRecord = {
  readonly run: RunKey;
  readonly askedBy: string;
  readonly spending?: RunSpending;
};

type RunLoaded<R extends SpendingRunRecord> =
  | { readonly kind: "found"; readonly value: R }
  | { readonly kind: "missing" }
  | { readonly kind: "unreadable"; readonly reason: string };

export type SpendingCatalogue<R extends SpendingRunRecord = SpendingRunRecord> =
  {
    readonly root: string;
    folderNames(folder: "runs"): Promise<
      | { readonly kind: "listed"; readonly names: readonly string[] }
      | {
          readonly kind: "unlisted";
          readonly folder: string;
          readonly code: string;
        }
    >;
    run(run: RunKey): RunLoaded<R>;
    writeRun(record: R): Promise<void>;
  };

type SpendingRunView = {
  readonly run: string;
  readonly label: string;
  readonly spending: RunSpending;
};

type LoadedState<R extends SpendingRunRecord> = {
  readonly record: SpendingRecord | null;
  readonly runs: ReadonlyMap<string, R>;
  readonly spendingRuns: readonly SpendingRunView[];
  readonly nextCount: number;
};

async function readAllRunRecords<R extends SpendingRunRecord>(
  catalogue: SpendingCatalogue<R>,
): Promise<SpendingResult<ReadonlyMap<string, R>>> {
  const listed = await catalogue.folderNames("runs");
  if (listed.kind === "unlisted")
    return unreadableSpending(
      `Catalogue folder ${listed.folder} cannot be listed (${listed.code}).`,
    );
  const runs = new Map<string, R>();
  const names = listed.names.filter((name) => !name.startsWith("."));
  for (const entry of names.toSorted()) {
    const displayPath = `catalogue/runs/${entry}`;
    if (!entry.endsWith(".json"))
      return unreadableSpending(
        `Unexpected file ${displayPath} in runs folder cannot be read as a Run record.`,
      );
    const parsedKey = RunKey.parse(entry.slice(0, -".json".length));
    if (!parsedKey.ok)
      return unreadableSpending(
        `File ${displayPath} does not have a valid Run key name.`,
      );
    const loaded = catalogue.run(parsedKey.value);
    if (loaded.kind !== "found")
      return unreadableSpending(
        loaded.kind === "unreadable"
          ? `Run record ${displayPath} is damaged: ${loaded.reason}.`
          : `Run record ${displayPath} disappeared while reading spending records.`,
      );
    runs.set(parsedKey.value.text, loaded.value);
  }
  return { ok: true, value: runs };
}

function collectSpendingRuns<R extends SpendingRunRecord>(
  runs: ReadonlyMap<string, R>,
): SpendingResult<{
  readonly spendingRuns: readonly SpendingRunView[];
  readonly maxCount: number;
}> {
  const spendingRuns: SpendingRunView[] = [];
  const seenCounts = new Map<number, string>();
  let maxCount = 0;
  for (const [name, record] of runs) {
    if (record.spending === undefined) continue;
    const prior = seenCounts.get(record.spending.count);
    if (prior !== undefined)
      return unreadableSpending(
        `Run records catalogue/runs/${prior}.json and catalogue/runs/${name}.json share the same spending count.`,
      );
    seenCounts.set(record.spending.count, name);
    if (record.spending.count > maxCount) maxCount = record.spending.count;
    spendingRuns.push({
      run: name,
      label: record.askedBy,
      spending: record.spending,
    });
  }
  return { ok: true, value: { spendingRuns, maxCount } };
}

function checkListedRuns<R extends SpendingRunRecord>(
  spendingRecord: SpendingRecord,
  runs: ReadonlyMap<string, R>,
): SpendingResult<true> {
  for (const listed of spendingRecord.runs) {
    const found = runs.get(listed.run);
    if (found === undefined || found.spending === undefined)
      return unreadableSpending(
        `Run record catalogue/runs/${listed.run}.json is missing its spending record listed in catalogue/spending/spending.json.`,
      );
    if (found.spending.count < listed.count)
      return unreadableSpending(
        `Run record catalogue/runs/${listed.run}.json does not agree with catalogue/spending/spending.json.`,
      );
  }
  return { ok: true, value: true };
}

export async function readSpendingState<R extends SpendingRunRecord>(
  catalogue: SpendingCatalogue<R>,
  allowMissingWithRuns: boolean,
): Promise<SpendingResult<LoadedState<R>>> {
  const file = readSpendingRecord(catalogue.root);
  if (!file.ok) return file;
  const loadedRuns = await readAllRunRecords(catalogue);
  if (!loadedRuns.ok) return loadedRuns;
  const collected = collectSpendingRuns(loadedRuns.value);
  if (!collected.ok) return collected;
  const { spendingRuns, maxCount } = collected.value;
  if (file.value === null) {
    if (spendingRuns.length > 0 && !allowMissingWithRuns)
      return unreadableSpending(
        "Spending file catalogue/spending/spending.json is missing while Run records hold spending reservations. Run spending cap plan --usd <amount> to set a cap and rebuild it.",
      );
    return {
      ok: true,
      value: {
        record: null,
        runs: loadedRuns.value,
        spendingRuns,
        nextCount: maxCount + 1,
      },
    };
  }
  const checked = checkListedRuns(file.value, loadedRuns.value);
  if (!checked.ok) return checked;
  return {
    ok: true,
    value: {
      record: file.value,
      runs: loadedRuns.value,
      spendingRuns,
      nextCount: Math.max(file.value.nextCount, maxCount + 1),
    },
  };
}

export function buildRunsList<R extends SpendingRunRecord>(
  runs: ReadonlyMap<string, R>,
): readonly SpendingRunEntry[] {
  const entries: SpendingRunEntry[] = [];
  for (const [run, record] of runs) {
    if (record.spending !== undefined)
      entries.push({ run, count: record.spending.count });
  }
  return entries.toSorted((a, b) => a.count - b.count);
}

async function readMonthState<R extends SpendingRunRecord>(input: {
  readonly catalogue: SpendingCatalogue<R>;
  readonly clock: SpendingClock;
  readonly allowMissingWithRuns: boolean;
  readonly month?: string;
}): Promise<SpendingResult<SpendingMonthTotal>> {
  const loaded = await readSpendingState(
    input.catalogue,
    input.allowMissingWithRuns,
  );
  if (!loaded.ok) return loaded;
  const { day, month: currentMonth } = localDayMonth(
    input.clock.now(),
    input.clock.localName,
  );
  return {
    ok: true,
    value: monthTotalOf({
      cap: loaded.value.record?.cap ?? null,
      resets: loaded.value.record?.resets ?? [],
      runs: loaded.value.spendingRuns,
      month: input.month ?? currentMonth,
      today: day,
    }),
  };
}

export function readSpendingMonth<R extends SpendingRunRecord>(input: {
  readonly catalogue: SpendingCatalogue<R>;
  readonly clock: SpendingClock;
  readonly month?: string;
}): Promise<SpendingResult<SpendingMonthTotal>> {
  return readMonthState({ ...input, allowMissingWithRuns: false });
}

export function readSpendingCapState<R extends SpendingRunRecord>(input: {
  readonly catalogue: SpendingCatalogue<R>;
  readonly clock: SpendingClock;
}): Promise<SpendingResult<SpendingMonthTotal>> {
  return readMonthState({ ...input, allowMissingWithRuns: true });
}

export async function listOpenSpendingRuns<R extends SpendingRunRecord>(input: {
  readonly catalogue: SpendingCatalogue<R>;
  readonly run: RunKey;
}): Promise<SpendingResult<readonly R[]>> {
  const loaded = await readSpendingState(input.catalogue, false);
  if (!loaded.ok) return loaded;
  const open: R[] = [];
  for (const [name, record] of loaded.value.runs) {
    if (
      name !== input.run.text &&
      record.spending !== undefined &&
      record.spending.ending === null
    )
      open.push(record);
  }
  return { ok: true, value: open };
}

export async function checkSpendingReserve<R extends SpendingRunRecord>(input: {
  readonly catalogue: SpendingCatalogue<R>;
  readonly clock: SpendingClock;
  readonly run: RunKey;
  readonly cost: number;
}): Promise<SpendingResult<SpendingMonthTotal>> {
  const loaded = await readSpendingState(input.catalogue, false);
  if (!loaded.ok) return loaded;
  const { day, month } = localDayMonth(
    input.clock.now(),
    input.clock.localName,
  );
  const existing = loaded.value.runs.get(input.run.text)?.spending;
  const decision = decideReserve({
    cap: loaded.value.record?.cap ?? null,
    resets: loaded.value.record?.resets ?? [],
    runs: loaded.value.spendingRuns,
    run: input.run.text,
    existing,
    cost: input.cost,
    day,
    month,
  });
  if (!decision.ok) return refusedSpending(decision.message);
  return {
    ok: true,
    value: monthTotalOf({
      cap: loaded.value.record?.cap ?? null,
      resets: loaded.value.record?.resets ?? [],
      runs: loaded.value.spendingRuns,
      month,
      today: day,
    }),
  };
}

export function reserveSpending<R extends SpendingRunRecord>(input: {
  readonly catalogue: SpendingCatalogue<R>;
  readonly clock: SpendingClock;
  readonly signal: AbortSignal;
  readonly run: RunKey;
  readonly cost: number;
}): Promise<SpendingResult<RunSpending>> {
  return withSpendingLock(
    input.catalogue.root,
    input.clock,
    input.signal,
    async (lock) => {
      const loaded = await readSpendingState(input.catalogue, false);
      if (!loaded.ok) return loaded;
      const runRecord = loaded.value.runs.get(input.run.text);
      if (runRecord === undefined)
        return unreadableSpending(
          `Run record catalogue/runs/${input.run.text}.json must exist before reserving spending.`,
        );
      const { day, month } = localDayMonth(
        input.clock.now(),
        input.clock.localName,
      );
      const decision = decideReserve({
        cap: loaded.value.record?.cap ?? null,
        resets: loaded.value.record?.resets ?? [],
        runs: loaded.value.spendingRuns,
        run: input.run.text,
        existing: runRecord.spending,
        cost: input.cost,
        day,
        month,
      });
      if (!decision.ok) return refusedSpending(decision.message);
      const baseRecord = loaded.value.record;
      if (baseRecord === null)
        return refusedSpending(
          "No monthly spending cap is set, so no picture can be drawn. Run spending cap plan --usd <amount> to set a cap first.",
        );
      const allRuns = new Map(loaded.value.runs);
      let finalSpending: RunSpending;
      let nextCount = loaded.value.nextCount;
      if (decision.reuse && runRecord.spending !== undefined) {
        finalSpending = runRecord.spending;
      } else {
        finalSpending = {
          count: nextCount,
          day,
          month,
          reserveCost: input.cost,
          settleCost: null,
          ending: null,
          causeCode: null,
        };
        nextCount += 1;
        if (!lock.stillHeld())
          return {
            ok: false,
            causeCode: "DOMAIN_CHANGE_HELD",
            message:
              "Spending lock was lost before writing the Run reservation. Run this command again.",
          };
        const updatedRun: R = { ...runRecord, spending: finalSpending };
        await input.catalogue.writeRun(updatedRun);
        allRuns.set(input.run.text, updatedRun);
      }
      const written = writeSpendingRecord(
        input.catalogue.root,
        { ...baseRecord, nextCount, runs: buildRunsList(allRuns) },
        lock,
      );
      return written.ok ? { ok: true, value: finalSpending } : written;
    },
  );
}

function listDiffers(
  existing: SpendingRecord,
  nextCount: number,
  nextList: readonly SpendingRunEntry[],
): boolean {
  return (
    nextCount !== existing.nextCount ||
    nextList.length !== existing.runs.length ||
    nextList.some((entry, idx) => {
      const prior = existing.runs[idx];
      return (
        prior === undefined ||
        prior.run !== entry.run ||
        prior.count !== entry.count
      );
    })
  );
}

export function settleSpending<R extends SpendingRunRecord>(input: {
  readonly catalogue: SpendingCatalogue<R>;
  readonly clock: SpendingClock;
  readonly signal: AbortSignal;
  readonly run: RunKey;
  readonly cost: number;
  readonly answer: SpendingSettleAnswer;
}): Promise<SpendingResult<RunSpending | null>> {
  return withSpendingLock(
    input.catalogue.root,
    input.clock,
    input.signal,
    async (lock) => {
      const loaded = await readSpendingState(input.catalogue, true);
      if (!loaded.ok) return loaded;
      const runRecord = loaded.value.runs.get(input.run.text);
      if (runRecord === undefined)
        return unreadableSpending(
          `Run record catalogue/runs/${input.run.text}.json cannot be found to settle spending.`,
        );
      const { day, month } = localDayMonth(
        input.clock.now(),
        input.clock.localName,
      );
      const settled = decideSettle(
        runRecord.spending,
        input.answer,
        input.cost,
        { count: loaded.value.nextCount, day, month },
      );
      if (settled.spending === undefined) return { ok: true, value: null };
      const allRuns = new Map(loaded.value.runs);
      const nextCount =
        runRecord.spending === undefined
          ? loaded.value.nextCount + 1
          : loaded.value.nextCount;
      if (settled.changed) {
        if (!lock.stillHeld())
          return {
            ok: false,
            causeCode: "DOMAIN_CHANGE_HELD",
            message:
              "Spending lock was lost before settling the Run record. Run this command again.",
          };
        const updatedRun: R = { ...runRecord, spending: settled.spending };
        await input.catalogue.writeRun(updatedRun);
        allRuns.set(input.run.text, updatedRun);
      }
      if (loaded.value.record !== null) {
        const nextList = buildRunsList(allRuns);
        if (listDiffers(loaded.value.record, nextCount, nextList)) {
          const written = writeSpendingRecord(
            input.catalogue.root,
            { ...loaded.value.record, nextCount, runs: nextList },
            lock,
          );
          if (!written.ok) return written;
        }
      }
      return { ok: true, value: settled.spending };
    },
  );
}
