import { command, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import type { Catalogue } from "../catalogue/catalogue.ts";
import { costToCents, parseSpendingMonth } from "../spending/cost.ts";
import { costLabelOf, costTextOf, formatCostCents } from "../spending/rules.ts";
import type { SpendingMonthTotal } from "../spending/rules.ts";
import { readSpendingMonth } from "../spending/store.ts";
import {
  spendingRefusedStation,
  spendingUnreadableStation,
} from "./spending-stations.ts";
import { unchangedStation } from "./stations.ts";
import type { Wiring } from "./wiring.ts";

const identity = "agent-content-studio.spending-show";

const monthFlag = {
  name: "--month",
  aliases: [],
  summary: "Optional local month to show as YYYY-MM; defaults to this month.",
  required: false,
  repeatable: false,
  value: {
    kind: "string",
    minLength: 1,
    maxLength: 16,
    choices: null,
    pattern: null,
  },
} as const;

export function spendingMonthData(summary: SpendingMonthTotal) {
  return {
    month: summary.month,
    capUsd: summary.cap === null ? null : costTextOf(summary.cap),
    capUsCents: summary.cap === null ? null : costToCents(summary.cap),
    spentUsCents: costToCents(summary.settleCost),
    heldUsCents: costToCents(summary.reserveCost),
    totalUsCents: costToCents(summary.totalCost),
    byLabel: summary.byLabel.map((entry) => ({
      askedBy: entry.label,
      spentUsCents: costToCents(entry.settleCost),
      heldUsCents: costToCents(entry.reserveCost),
      totalUsCents: costToCents(entry.totalCost),
    })),
    day: summary.day,
    dayCount: summary.dayCount,
    dayLimit: summary.dayLimit,
    stopped: summary.resetRuns.length > 0,
  };
}

function monthMessage(summary: SpendingMonthTotal): string {
  const capText =
    summary.cap === null
      ? "no cap set (run spending cap plan --usd <amount> to set one)"
      : `cap ${costLabelOf(summary.cap)}`;
  const stopText =
    summary.resetRuns.length > 0
      ? " Pictures are stopped; run spending reset plan."
      : "";
  return `Spending for ${summary.month}: ${capText}; spent ${formatCostCents(summary.settleCost)}, held ${formatCostCents(summary.reserveCost)}, total ${formatCostCents(summary.totalCost)}; today (${summary.day}): ${String(summary.dayCount)} of ${String(summary.dayLimit)} pictures.${stopText}`;
}

export function spendingMonth(wiring: Wiring, catalogue: Catalogue) {
  return command({
    identity,
    route: ["spending", "show"],
    summary:
      "Show monthly spending totals by label, spent and held apart, today's picture count, the cap, and whether pictures are stopped. Changes nothing.",
    input: { ...emptyInput, options: [monthFlag] },
    capabilities: {},
    stations: [
      unchangedStation(identity, "The spending totals were read."),
      spendingRefusedStation(identity),
      spendingUnreadableStation(identity),
    ],
    run: async (input, context) => {
      let month: string | undefined;
      if (input["--month"] !== undefined) {
        const parsed = parseSpendingMonth(input["--month"]);
        if (!parsed.ok)
          return context.result(
            { commandIdentity: identity, causeCode: "DOMAIN_SPENDING_REFUSED" },
            {
              message: parsed.message,
              data: null,
              effects: unchangedEffects,
            },
          );
        month = parsed.value;
      }
      const loaded = await readSpendingMonth({
        catalogue,
        clock: wiring.clock,
        ...(month === undefined ? {} : { month }),
      });
      if (!loaded.ok)
        return context.result(
          {
            commandIdentity: identity,
            causeCode:
              loaded.causeCode === "DOMAIN_SPENDING_REFUSED"
                ? "DOMAIN_SPENDING_REFUSED"
                : "DOMAIN_SPENDING_UNREADABLE",
          },
          {
            message: loaded.message,
            data: null,
            effects: unchangedEffects,
          },
        );
      return context.result(
        {
          commandIdentity: identity,
          causeCode: "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
        },
        {
          message: monthMessage(loaded.value),
          data: spendingMonthData(loaded.value),
          effects: unchangedEffects,
        },
      );
    },
  });
}
