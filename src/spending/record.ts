import { RunKey } from "../artifact/rules.ts";
import { fieldOf, unknownFieldOf } from "../pack/rules.ts";
import { maxCapCost } from "./cost.ts";
import { countOf } from "./rules.ts";

type SpendingCapChange = {
  readonly at: number;
  readonly oldCap: number | null;
  readonly newCap: number;
};

type SpendingResetEntry = {
  readonly at: number;
  readonly fromOrder: number;
  readonly runs: readonly string[];
};

export type SpendingRunEntry = {
  readonly run: string;
  readonly order: number;
};

export type SpendingRecord = {
  readonly version: 1;
  readonly cap: number | null;
  readonly capChanges: readonly SpendingCapChange[];
  readonly resets: readonly SpendingResetEntry[];
  readonly nextOrder: number;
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
    value <= maxCapCost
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
  const fromOrder = countOf(fieldOf(raw, "fromOrder"));
  const rawRuns = fieldOf(raw, "runs");
  if (
    typeof at !== "number" ||
    !Number.isSafeInteger(at) ||
    fromOrder === undefined ||
    !Array.isArray(rawRuns) ||
    rawRuns.length === 0
  )
    return undefined;
  const runs: string[] = [];
  for (const item of rawRuns) {
    if (typeof item !== "string" || !RunKey.parse(item).ok) return undefined;
    runs.push(item);
  }
  return { at, fromOrder, runs };
}

function parseRunEntry(raw: unknown): SpendingRunEntry | undefined {
  if (unknownFieldOf(raw, runEntryFields) !== undefined) return undefined;
  const run = fieldOf(raw, "run");
  const order = countOf(fieldOf(raw, "order"));
  if (typeof run !== "string" || !RunKey.parse(run).ok || order === undefined)
    return undefined;
  return { run, order };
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
  nextOrder: number,
): SpendingRunEntry[] | undefined {
  const entries = parseArray(raw, parseRunEntry);
  if (entries === undefined) return undefined;
  const seenRuns = new Set<string>();
  const seenOrders = new Set<number>();
  for (const entry of entries) {
    if (
      entry.order >= nextOrder ||
      seenRuns.has(entry.run) ||
      seenOrders.has(entry.order)
    )
      return undefined;
    seenRuns.add(entry.run);
    seenOrders.add(entry.order);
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
  const nextOrder = countOf(fieldOf(raw, "nextOrder"));
  if (cap === undefined || nextOrder === undefined) return undefined;
  const capChanges = parseArray(fieldOf(raw, "capChanges"), parseCapChange);
  const resets = parseArray(fieldOf(raw, "resets"), parseResetEntry);
  const runs = parseUniqueRuns(fieldOf(raw, "runs"), nextOrder);
  if (
    capChanges === undefined ||
    resets === undefined ||
    runs === undefined ||
    resets.some((entry) => entry.fromOrder > nextOrder)
  )
    return undefined;
  return { version: 1, cap, capChanges, resets, nextOrder, runs };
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
      fromOrder: entry.fromOrder,
      runs: [...entry.runs],
    })),
    nextOrder: record.nextOrder,
    runs: record.runs.map((entry) => ({
      run: entry.run,
      order: entry.order,
    })),
  };
}
