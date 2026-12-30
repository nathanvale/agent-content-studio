import { RunKey } from "../artifact/rules.ts";
import { fieldOf, unknownFieldOf } from "../pack/rules.ts";

const maxCapUnits = 10_000 * 1_000_000;

type SpendingCapChange = {
  readonly at: number;
  readonly oldCap: number | null;
  readonly newCap: number;
};

type SpendingResetEntry = {
  readonly at: number;
  readonly fromCount: number;
  readonly runs: readonly string[];
};

export type SpendingRunEntry = {
  readonly run: string;
  readonly count: number;
};

export type SpendingRecord = {
  readonly version: 1;
  readonly cap: number | null;
  readonly capChanges: readonly SpendingCapChange[];
  readonly resets: readonly SpendingResetEntry[];
  readonly nextCount: number;
  readonly runs: readonly SpendingRunEntry[];
};

const spendingRecordFields = [
  "version",
  "cap",
  "capChanges",
  "resets",
  "nextOrder",
  "runs",
];
const capChangeFields = ["at", "oldCap", "newCap"];
const resetEntryFields = ["at", "fromOrder", "runs"];
const runEntryFields = ["run", "order"];

function capUnitOf(value: unknown): number | undefined {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= maxCapUnits
    ? value
    : undefined;
}

function positiveIntOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1
    ? value
    : undefined;
}

function parseCapChange(raw: unknown): SpendingCapChange | undefined {
  if (unknownFieldOf(raw, capChangeFields) !== undefined) return undefined;
  const at = fieldOf(raw, "at");
  const rawOld = fieldOf(raw, "oldCap");
  const oldCap = rawOld === null ? null : capUnitOf(rawOld);
  const newCap = capUnitOf(fieldOf(raw, "newCap"));
  if (
    typeof at !== "number" ||
    !Number.isSafeInteger(at) ||
    oldCap === undefined ||
    newCap === undefined
  )
    return undefined;
  return { at, oldCap, newCap };
}

function parseResetEntry(raw: unknown): SpendingResetEntry | undefined {
  if (unknownFieldOf(raw, resetEntryFields) !== undefined) return undefined;
  const at = fieldOf(raw, "at");
  const fromCount = positiveIntOf(fieldOf(raw, "fromOrder"));
  const rawRuns = fieldOf(raw, "runs");
  if (
    typeof at !== "number" ||
    !Number.isSafeInteger(at) ||
    fromCount === undefined ||
    !Array.isArray(rawRuns) ||
    rawRuns.length === 0
  )
    return undefined;
  const runs: string[] = [];
  for (const item of rawRuns) {
    if (typeof item !== "string" || !RunKey.parse(item).ok) return undefined;
    runs.push(item);
  }
  return { at, fromCount, runs };
}

function parseRunEntry(raw: unknown): SpendingRunEntry | undefined {
  if (unknownFieldOf(raw, runEntryFields) !== undefined) return undefined;
  const run = fieldOf(raw, "run");
  const count = positiveIntOf(fieldOf(raw, "order"));
  if (typeof run !== "string" || !RunKey.parse(run).ok || count === undefined)
    return undefined;
  return { run, count };
}

function parseArray<T>(
  raw: unknown,
  parseItem: (item: unknown) => T | undefined,
): T[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const result: T[] = [];
  for (const item of raw) {
    const parsed = parseItem(item);
    if (parsed === undefined) return undefined;
    result.push(parsed);
  }
  return result;
}

function parseUniqueRuns(
  raw: unknown,
  nextCount: number,
): SpendingRunEntry[] | undefined {
  const entries = parseArray(raw, parseRunEntry);
  if (entries === undefined) return undefined;
  const seenRuns = new Set<string>();
  const seenCounts = new Set<number>();
  for (const entry of entries) {
    if (
      entry.count >= nextCount ||
      seenRuns.has(entry.run) ||
      seenCounts.has(entry.count)
    )
      return undefined;
    seenRuns.add(entry.run);
    seenCounts.add(entry.count);
  }
  return entries;
}

export function parseSpendingRecord(raw: unknown): SpendingRecord | undefined {
  if (
    unknownFieldOf(raw, spendingRecordFields) !== undefined ||
    fieldOf(raw, "version") !== 1
  )
    return undefined;
  const rawCap = fieldOf(raw, "cap");
  const cap = rawCap === null ? null : capUnitOf(rawCap);
  const nextCount = positiveIntOf(fieldOf(raw, "nextOrder"));
  if (cap === undefined || nextCount === undefined) return undefined;
  const capChanges = parseArray(fieldOf(raw, "capChanges"), parseCapChange);
  const resets = parseArray(fieldOf(raw, "resets"), parseResetEntry);
  const runs = parseUniqueRuns(fieldOf(raw, "runs"), nextCount);
  if (
    capChanges === undefined ||
    resets === undefined ||
    runs === undefined ||
    resets.some((entry) => entry.fromCount > nextCount)
  )
    return undefined;
  return { version: 1, cap, capChanges, resets, nextCount, runs };
}

export function spendingRecordJson(
  record: SpendingRecord,
): Record<string, unknown> {
  return {
    version: 1,
    cap: record.cap,
    capChanges: record.capChanges.map((entry) => ({
      at: entry.at,
      oldCap: entry.oldCap,
      newCap: entry.newCap,
    })),
    resets: record.resets.map((entry) => ({
      at: entry.at,
      fromOrder: entry.fromCount,
      runs: [...entry.runs],
    })),
    nextOrder: record.nextCount,
    runs: record.runs.map((entry) => ({
      run: entry.run,
      order: entry.count,
    })),
  };
}
