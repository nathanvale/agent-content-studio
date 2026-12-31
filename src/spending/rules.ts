import { fieldOf, unknownFieldOf } from "../pack/rules.ts";

export const missingCapMessage =
  "No monthly spending cap is set, so no picture can be drawn. Run spending cap plan --usd <amount> to set a cap first.";
const spendingDayLimit = 20;
const unitsPerCent = 10_000;
const unitsPerDollar = 1_000_000;
const maxSafeCost = Number.MAX_SAFE_INTEGER;

type SpendingEnding = "done" | "blocked" | "failed" | "in-doubt" | "not-sent";

export type RunSpending = {
  readonly order: number;
  readonly day: string;
  readonly month: string;
  readonly reserveCost: number;
  readonly settleCost: number | null;
  readonly ending: SpendingEnding | null;
  readonly causeCode: string | null;
};

type SpendingResetMark = {
  readonly fromOrder: number;
};

export type SpendingSettleAnswer =
  | { readonly kind: "done"; readonly realCost: number }
  | { readonly kind: "blocked" }
  | {
      readonly kind: "failed";
      readonly sent: boolean | "unknown";
      readonly paid: "yes" | "no" | "unknown";
      readonly usageCost: number | null;
      readonly causeCode: string;
    }
  | { readonly kind: "in-doubt"; readonly causeCode: string }
  | { readonly kind: "not-sent"; readonly causeCode: string };

type SpendingLabelTotal = {
  readonly label: string;
  readonly settleCost: number;
  readonly reserveCost: number;
  readonly totalCost: number;
};

export type SpendingResetRun = {
  readonly run: string;
  readonly day: string;
  readonly causeCode: string | null;
};

export type SpendingMonthTotal = {
  readonly month: string;
  readonly cap: number | null;
  readonly settleCost: number;
  readonly reserveCost: number;
  readonly totalCost: number;
  readonly byLabel: readonly SpendingLabelTotal[];
  readonly day: string;
  readonly dayCount: number;
  readonly dayLimit: number;
  readonly resetRuns: readonly SpendingResetRun[];
  readonly openRuns: readonly SpendingResetRun[];
};

export type SpendingClock = {
  now(): number;
  wait(milliseconds: number, signal: AbortSignal): Promise<void>;
  readonly timeZone: string;
};

export type SpendingRunView = {
  readonly run: string;
  readonly label: string;
  readonly spending: RunSpending;
};

type LimitMode =
  | { readonly kind: "clear" }
  | { readonly kind: "one"; readonly openRun: SpendingResetRun | null }
  | { readonly kind: "reset"; readonly runs: readonly SpendingResetRun[] };

function nonNegativeIntOf(value: unknown): number | undefined {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= maxSafeCost
    ? value
    : undefined;
}

export function countOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1
    ? value
    : undefined;
}

export function isValidMonth(value: string): boolean {
  if (!/^\d{4}-\d{2}$/.test(value)) return false;
  const month = Number(value.slice(5, 7));
  return month >= 1 && month <= 12;
}

export function isValidDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const probe = new Date(Date.UTC(year, month - 1, day));
  return (
    probe.getUTCFullYear() === year &&
    probe.getUTCMonth() === month - 1 &&
    probe.getUTCDate() === day
  );
}

export function formatCostCents(cost: number): string {
  const wholeCents = Math.floor(cost / unitsPerCent);
  const frac = cost % unitsPerCent;
  if (frac === 0) return `${String(wholeCents)} US cents`;
  const trimmed = String(frac).padStart(4, "0").replace(/0+$/, "");
  return `${String(wholeCents)}.${trimmed} US cents`;
}

export function costTextOf(cost: number): string {
  const whole = Math.floor(cost / unitsPerDollar);
  const remainder = cost % unitsPerDollar;
  const cents = Math.floor(remainder / unitsPerCent);
  const subCents = remainder % unitsPerCent;
  const base = `${String(whole)}.${String(cents).padStart(2, "0")}`;
  if (subCents === 0) return base;
  const extra = String(subCents).padStart(4, "0").replace(/0+$/, "");
  return `${base}${extra}`;
}

export function costLabelOf(cost: number): string {
  return `${costTextOf(cost)} US dollars`;
}

export function localDayMonth(
  nowMs: number,
  timeZone: string,
): { readonly day: string; readonly month: string } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(nowMs));
  const year = parts.find((part) => part.type === "year")?.value ?? "";
  const month = parts.find((part) => part.type === "month")?.value ?? "";
  const day = parts.find((part) => part.type === "day")?.value ?? "";
  return { day: `${year}-${month}-${day}`, month: `${year}-${month}` };
}

const runSpendingFields = [
  "order",
  "day",
  "month",
  "reserved",
  "settled",
  "ending",
  "causeCode",
];

function spendingEndingOf(value: unknown): SpendingEnding | undefined {
  return value === "done" ||
    value === "blocked" ||
    value === "failed" ||
    value === "in-doubt" ||
    value === "not-sent"
    ? value
    : undefined;
}

export function parseRunSpending(raw: unknown): RunSpending | undefined {
  if (unknownFieldOf(raw, runSpendingFields) !== undefined) return undefined;
  const order = countOf(fieldOf(raw, "order"));
  const day = fieldOf(raw, "day");
  const month = fieldOf(raw, "month");
  const reserveCost = nonNegativeIntOf(fieldOf(raw, "reserved"));
  const rawSettleCost = fieldOf(raw, "settled");
  const rawEnding = fieldOf(raw, "ending");
  const causeCode = fieldOf(raw, "causeCode");
  if (
    order === undefined ||
    typeof day !== "string" ||
    !isValidDay(day) ||
    typeof month !== "string" ||
    !isValidMonth(month) ||
    !day.startsWith(`${month}-`) ||
    reserveCost === undefined
  )
    return undefined;
  if (rawEnding === null) {
    return rawSettleCost === null && causeCode === null
      ? {
          order,
          day,
          month,
          reserveCost,
          settleCost: null,
          ending: null,
          causeCode: null,
        }
      : undefined;
  }
  const ending = spendingEndingOf(rawEnding);
  const settleCost = nonNegativeIntOf(rawSettleCost);
  if (
    ending === undefined ||
    settleCost === undefined ||
    (ending === "not-sent" && settleCost !== 0) ||
    (causeCode !== null &&
      (typeof causeCode !== "string" || causeCode.length === 0))
  )
    return undefined;
  return { order, day, month, reserveCost, settleCost, ending, causeCode };
}

export function runSpendingJson(
  spending: RunSpending,
): Record<string, unknown> {
  return {
    order: spending.order,
    day: spending.day,
    month: spending.month,
    reserved: spending.reserveCost,
    settled: spending.settleCost,
    ending: spending.ending,
    causeCode: spending.causeCode,
  };
}

type SettledOutcome = {
  readonly ending: SpendingEnding;
  readonly settleCost: number;
  readonly causeCode: string | null;
};

function settleOutcomeFor(
  answer: SpendingSettleAnswer,
  baseCost: number,
  hasCurrent: boolean,
): SettledOutcome | null {
  switch (answer.kind) {
    case "not-sent":
      return hasCurrent
        ? { ending: "not-sent", settleCost: 0, causeCode: answer.causeCode }
        : null;
    case "done":
      return { ending: "done", settleCost: answer.realCost, causeCode: null };
    case "blocked":
      return { ending: "blocked", settleCost: baseCost, causeCode: "blocked" };
    case "in-doubt":
      return {
        ending: "in-doubt",
        settleCost: baseCost,
        causeCode: answer.causeCode,
      };
    case "failed": {
      if (answer.sent === false)
        return hasCurrent
          ? { ending: "not-sent", settleCost: 0, causeCode: answer.causeCode }
          : null;
      const cost =
        answer.usageCost !== null
          ? answer.usageCost
          : answer.paid === "no"
            ? 0
            : baseCost;
      return {
        ending: "failed",
        settleCost: cost,
        causeCode: answer.causeCode,
      };
    }
    default: {
      const unhandled: never = answer;
      return unhandled;
    }
  }
}

export function decideSettle(
  current: RunSpending | undefined,
  answer: SpendingSettleAnswer,
  fallbackCost: number,
  fresh: {
    readonly order: number;
    readonly day: string;
    readonly month: string;
  },
): { readonly changed: boolean; readonly spending: RunSpending | undefined } {
  if (current !== undefined && current.ending !== null) {
    const canUpdateDoubt =
      current.ending === "in-doubt" &&
      (answer.kind === "done" ||
        answer.kind === "blocked" ||
        answer.kind === "failed");
    if (!canUpdateDoubt) return { changed: false, spending: current };
  }
  const outcome = settleOutcomeFor(
    answer,
    current?.reserveCost ?? fallbackCost,
    current !== undefined,
  );
  if (outcome === null) return { changed: false, spending: undefined };
  const next: RunSpending =
    current === undefined
      ? {
          order: fresh.order,
          day: fresh.day,
          month: fresh.month,
          reserveCost: outcome.settleCost,
          ...outcome,
        }
      : { ...current, ...outcome };
  const unchanged =
    current !== undefined &&
    current.ending === next.ending &&
    current.settleCost === next.settleCost &&
    current.causeCode === next.causeCode;
  return { changed: !unchanged, spending: next };
}

type LimitAccumulator = {
  mode: "clear" | "one" | "reset";
  consecutive: SpendingResetRun[];
  openRun: SpendingResetRun | null;
};

function stepLimitMode(acc: LimitAccumulator, entry: SpendingRunView): void {
  const { spending } = entry;
  if (spending.ending === "not-sent" || spending.ending === "blocked") return;
  if (spending.ending === null) {
    if (acc.mode === "one")
      acc.openRun = { run: entry.run, day: spending.day, causeCode: null };
    return;
  }
  if (spending.ending === "done") {
    acc.mode = "clear";
    acc.consecutive = [];
    acc.openRun = null;
    return;
  }
  const item: SpendingResetRun = {
    run: entry.run,
    day: spending.day,
    causeCode: spending.causeCode,
  };
  if (acc.mode === "one") {
    acc.mode = "reset";
    acc.consecutive = [item];
    acc.openRun = null;
  } else if (acc.mode === "clear") {
    acc.consecutive.push(item);
    if (acc.consecutive.length >= 3) acc.mode = "reset";
  }
}

export function decideLimitState(
  resets: readonly SpendingResetMark[],
  runs: readonly SpendingRunView[],
): LimitMode {
  const lastReset = resets[resets.length - 1];
  const fromOrder = lastReset?.fromOrder ?? 1;
  const ordered = runs
    .filter((entry) => entry.spending.order >= fromOrder)
    .toSorted((a, b) => a.spending.order - b.spending.order);
  const acc: LimitAccumulator = {
    mode: lastReset === undefined ? "clear" : "one",
    consecutive: [],
    openRun: null,
  };
  for (const entry of ordered) stepLimitMode(acc, entry);
  if (acc.mode === "reset") return { kind: "reset", runs: acc.consecutive };
  if (acc.mode === "one") return { kind: "one", openRun: acc.openRun };
  return { kind: "clear" };
}

export function monthTotalOf(input: {
  readonly cap: number | null;
  readonly resets: readonly SpendingResetMark[];
  readonly runs: readonly SpendingRunView[];
  readonly month: string;
  readonly today: string;
}): SpendingMonthTotal {
  const { cap, resets, runs, month, today } = input;
  let settleCost = 0;
  let reserveCost = 0;
  let dayCount = 0;
  const labels = new Map<string, { settleCost: number; reserveCost: number }>();
  for (const entry of runs) {
    const { spending } = entry;
    if (spending.ending === "not-sent") continue;
    if (spending.day === today) dayCount += 1;
    if (spending.month !== month) continue;
    const bucket = labels.get(entry.label) ?? { settleCost: 0, reserveCost: 0 };
    if (spending.ending === null) {
      reserveCost += spending.reserveCost;
      bucket.reserveCost += spending.reserveCost;
    } else {
      const paid = spending.settleCost ?? 0;
      settleCost += paid;
      bucket.settleCost += paid;
    }
    labels.set(entry.label, bucket);
  }
  const byLabel: SpendingLabelTotal[] = [...labels.entries()]
    .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([label, counts]) => ({
      label,
      settleCost: counts.settleCost,
      reserveCost: counts.reserveCost,
      totalCost: counts.settleCost + counts.reserveCost,
    }));
  const limitMode = decideLimitState(resets, runs);
  return {
    month,
    cap,
    settleCost,
    reserveCost,
    totalCost: settleCost + reserveCost,
    byLabel,
    day: today,
    dayCount,
    dayLimit: spendingDayLimit,
    resetRuns: limitMode.kind === "reset" ? limitMode.runs : [],
    openRuns:
      limitMode.kind === "one" && limitMode.openRun !== null
        ? [limitMode.openRun]
        : [],
  };
}

export function decideReserve(input: {
  readonly cap: number | null;
  readonly resets: readonly SpendingResetMark[];
  readonly runs: readonly SpendingRunView[];
  readonly run: string;
  readonly existing: RunSpending | undefined;
  readonly cost: number;
  readonly day: string;
  readonly month: string;
}):
  | {
      readonly ok: true;
      readonly next: "reserve" | "reuse" | "move-to-end";
    }
  | { readonly ok: false; readonly message: string } {
  const { cap, resets, runs, run, existing, cost, day, month } = input;
  if (cap === null) return { ok: false, message: missingCapMessage };
  const limitMode = decideLimitState(resets, runs);
  if (limitMode.kind === "reset")
    return {
      ok: false,
      message:
        "Pictures are stopped after repeated failures. Run spending reset plan to inspect the runs and reset the limit.",
    };
  if (
    limitMode.kind === "one" &&
    limitMode.openRun !== null &&
    limitMode.openRun.run !== run
  )
    return {
      ok: false,
      message: `After a reset, only one picture may run at a time, and Run ${limitMode.openRun.run} is not finished. Run its own meme make command again to finish it, or run spending reset plan to go on without it.`,
    };
  if (existing?.ending === null) {
    const fromOrder = resets[resets.length - 1]?.fromOrder ?? 1;
    return {
      ok: true,
      next: existing.order < fromOrder ? "move-to-end" : "reuse",
    };
  }
  if (existing !== undefined && existing.ending !== "not-sent")
    return {
      ok: false,
      message:
        existing.ending === "in-doubt"
          ? `Run ${run} is in doubt: its request may have been sent and paid for, and its files no longer say. Nothing was sent now. Put its files back, or look at the Studio's own usage page before you start a new Run.`
          : `Run ${run} already settled as ${existing.ending} and cannot reserve spending again.`,
    };
  const summary = monthTotalOf({ cap, resets, runs, month, today: day });
  if (summary.dayCount >= spendingDayLimit)
    return {
      ok: false,
      message: `The daily limit of ${String(spendingDayLimit)} pictures for ${day} is already reached. Wait until the next local day to draw another picture.`,
    };
  if (summary.totalCost + cost > cap)
    return {
      ok: false,
      message: `Drawing this picture would pass the monthly spending cap for ${month}: current total is ${formatCostCents(summary.totalCost)} (${costLabelOf(summary.totalCost)}), this picture is ${formatCostCents(cost)} (${costLabelOf(cost)}), and the cap is ${formatCostCents(cap)} (${costLabelOf(cap)}). Run spending cap plan --usd <amount> to change the cap.`,
    };
  return { ok: true, next: "reserve" };
}
