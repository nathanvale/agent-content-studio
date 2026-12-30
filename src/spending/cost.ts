import { sha256Of } from "../keep/rules.ts";

const unitsPerCent = 10_000;
const unitsPerDollar = 1_000_000;
const maxCapUsd = 10_000;
export const maxCapCost = maxCapUsd * unitsPerDollar;

export function parseSpendingMonth(
  raw: string,
):
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly message: string } {
  const valid =
    /^\d{4}-\d{2}$/.test(raw) &&
    Number(raw.slice(5, 7)) >= 1 &&
    Number(raw.slice(5, 7)) <= 12;
  return valid
    ? { ok: true, value: raw }
    : {
        ok: false,
        message: `Month ${JSON.stringify(raw)} is not valid. Pass --month as YYYY-MM, such as 2026-12.`,
      };
}

export function parseCapCost(
  raw: string,
):
  | { readonly ok: true; readonly value: number }
  | { readonly ok: false; readonly message: string } {
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(raw))
    return {
      ok: false,
      message: `Amount ${JSON.stringify(raw)} is not a valid US dollar amount. Pass a plain decimal from 0 to ${String(maxCapUsd)} with at most 2 decimal places.`,
    };
  const dot = raw.indexOf(".");
  const whole = Number(dot === -1 ? raw : raw.slice(0, dot));
  const cents = Number(dot === -1 ? "00" : raw.slice(dot + 1).padEnd(2, "0"));
  if (
    !Number.isSafeInteger(whole) ||
    !Number.isSafeInteger(cents) ||
    whole > maxCapUsd ||
    (whole === maxCapUsd && cents > 0)
  )
    return {
      ok: false,
      message: `Amount ${raw} US dollars is above the maximum of ${String(maxCapUsd)} US dollars.`,
    };
  const total = whole * unitsPerDollar + cents * unitsPerCent;
  return total <= maxCapCost
    ? { ok: true, value: total }
    : {
        ok: false,
        message: `Amount ${raw} US dollars is above the maximum of ${String(maxCapUsd)} US dollars.`,
      };
}

export function centsToCost(usCents: number): number {
  if (!Number.isFinite(usCents) || usCents < 0)
    throw new Error(`Invalid US cents cost: ${String(usCents)}`);
  const scaled = Math.round(usCents * unitsPerCent);
  if (!Number.isSafeInteger(scaled) || scaled < 0)
    throw new Error(`US cents cost out of safe range: ${String(usCents)}`);
  return scaled;
}

export function costToCents(cost: number): number {
  return cost / unitsPerCent;
}

export function capPlanSha256(oldCap: number | null, newCap: number): string {
  return sha256Of(
    new TextEncoder().encode(
      JSON.stringify({ kind: "spending-cap", oldCap, newCap }),
    ),
  );
}

export function resetPlanSha256(
  runs: readonly string[],
  notFinished: boolean,
): string {
  return sha256Of(
    new TextEncoder().encode(
      JSON.stringify({
        kind: notFinished ? "spending-reset-not-finished" : "spending-reset",
        runs: [...runs],
      }),
    ),
  );
}

export function atCapLimit(totalCost: number, cap: number | null): boolean {
  return cap !== null && cap > 0 && totalCost * 5 >= cap * 4;
}
