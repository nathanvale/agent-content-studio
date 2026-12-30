import { fieldOf, unknownFieldOf } from "../../pack/rules.ts";
import { countOf, isValidDay, isValidMonth } from "../rules.ts";
import type { RunSpending } from "../rules.ts";

type SpendingEnding = "done" | "blocked" | "failed" | "in-doubt" | "not-sent";

export type LeftRunSpending = {
  readonly order: number;
  readonly day: string;
  readonly month: string;
  readonly cost: number;
  readonly ending: SpendingEnding;
};

const leftRunSpendingFields = ["order", "day", "month", "cost", "ending"];

function endingOf(value: unknown): SpendingEnding | undefined {
  return value === "done" ||
    value === "blocked" ||
    value === "failed" ||
    value === "in-doubt" ||
    value === "not-sent"
    ? value
    : undefined;
}

export function parseLeftRunSpending(
  raw: unknown,
): LeftRunSpending | undefined {
  if (unknownFieldOf(raw, leftRunSpendingFields) !== undefined)
    return undefined;
  const order = countOf(fieldOf(raw, "order"));
  const day = fieldOf(raw, "day");
  const month = fieldOf(raw, "month");
  const rawCost = fieldOf(raw, "cost");
  const cost =
    typeof rawCost === "number" && Number.isSafeInteger(rawCost) && rawCost >= 0
      ? rawCost
      : undefined;
  const ending = endingOf(fieldOf(raw, "ending"));
  if (
    order === undefined ||
    typeof day !== "string" ||
    !isValidDay(day) ||
    typeof month !== "string" ||
    !isValidMonth(month) ||
    !day.startsWith(`${month}-`) ||
    cost === undefined ||
    ending === undefined ||
    (ending === "not-sent" && cost !== 0)
  )
    return undefined;
  return { order, day, month, cost, ending };
}

export function leftRunSpendingJson(
  spending: LeftRunSpending,
): Record<string, unknown> {
  return {
    order: spending.order,
    day: spending.day,
    month: spending.month,
    cost: spending.cost,
    ending: spending.ending,
  };
}

export function runSpendingFromLeft(spending: LeftRunSpending): RunSpending {
  return {
    order: spending.order,
    day: spending.day,
    month: spending.month,
    reserveCost: spending.cost,
    settleCost: spending.cost,
    ending: spending.ending,
    causeCode: null,
  };
}
