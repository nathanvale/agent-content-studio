import { station, unchangedEffects } from "agent-cli-kernel";
import type { Refusal } from "agent-cli-kernel/addons/state";
import type { SpendingErrorCode } from "../spending/store.ts";
import { causes } from "./causes.ts";
import { stateText } from "./change-ending.ts";
import { coordinationCause } from "./preflight.ts";
import { repairAction, words } from "./stations.ts";

type SpendingWriteRefuseCause =
  | "DOMAIN_SPENDING_REFUSED"
  | "DOMAIN_SPENDING_UNREADABLE"
  | "DOMAIN_YES_MISMATCH"
  | "DOMAIN_CHANGE_HELD"
  | "DOMAIN_STEP_FAILED"
  | "DOMAIN_RUN_UNRESOLVED"
  | "DOMAIN_STATE_UNAVAILABLE";

export function spendingOutcomeRefusal(
  outcome:
    | Refusal
    | {
        readonly kind: "ran";
        readonly proof: { readonly transactionState: string };
      },
  ending:
    | {
        readonly kind: "refused";
        readonly causeCode: SpendingWriteRefuseCause;
        readonly message: string;
      }
    | { readonly kind: "threw"; readonly reason: string }
    | { readonly kind: string },
  notStarted: string,
): {
  readonly causeCode: SpendingWriteRefuseCause;
  readonly message: string;
} | null {
  if (outcome.kind !== "ran") {
    const refused = coordinationCause(outcome);
    return {
      causeCode: refused.causeCode,
      message: `Nothing changed. ${refused.message}`,
    };
  }
  if (ending.kind === "refused" && "causeCode" in ending && "message" in ending)
    return { causeCode: ending.causeCode, message: ending.message };
  if (outcome.proof.transactionState === "unchanged") {
    const reason =
      ending.kind === "threw" && "reason" in ending
        ? ending.reason
        : notStarted;
    return {
      causeCode: "DOMAIN_STEP_FAILED",
      message: `Nothing changed: ${reason}.`,
    };
  }
  return null;
}

export function spendingReadCause(
  causeCode: SpendingErrorCode,
): "DOMAIN_SPENDING_REFUSED" | "DOMAIN_SPENDING_UNREADABLE" {
  return causeCode === "DOMAIN_SPENDING_REFUSED"
    ? "DOMAIN_SPENDING_REFUSED"
    : "DOMAIN_SPENDING_UNREADABLE";
}

export function spendingPlanError<const I extends string>(
  identity: I,
  loaded: {
    readonly causeCode: SpendingErrorCode;
    readonly message: string;
  },
) {
  return {
    key: {
      commandIdentity: identity,
      causeCode: spendingReadCause(loaded.causeCode),
    },
    body: {
      message: loaded.message,
      data: null,
      effects: unchangedEffects,
    },
  } as const;
}

export function unknownSpendingMessage(
  actionLabel: string,
  outcome: Parameters<typeof stateText>[0],
  ending: { readonly kind: string; readonly reason?: string },
  rerun: string,
): string {
  const reason =
    ending.kind === "threw" && ending.reason !== undefined
      ? `: ${ending.reason}`
      : "";
  return `${actionLabel} is not confirmed${reason}.${stateText(outcome, reason)} Run ${rerun}.`;
}

export function spendingYesFlag(summary: string) {
  return {
    name: "--yes",
    aliases: [],
    summary,
    required: true,
    repeatable: false,
    value: {
      kind: "string",
      minLength: 1,
      maxLength: 64,
      choices: null,
      pattern: null,
    },
  } as const;
}

export function spendingRefusedStation<const I extends string>(identity: I) {
  const repair =
    "Read the message to see which spending limit or rule refused this command, then adjust the cap or reset the stop if appropriate.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_SPENDING_REFUSED",
      "A spending limit, missing cap, stop, or invalid spending input refused this command.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_SPENDING_REFUSED",
    guidance: repairAction(repair),
  });
}

export function spendingUnreadableStation<const I extends string>(identity: I) {
  const repair =
    "Read the message to see which spending or Run file cannot be read or does not agree, repair it under XDG_STATE_HOME/agent-content-studio, then run this command again.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_SPENDING_UNREADABLE",
      "The spending records or Run records cannot be read or do not agree.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_SPENDING_UNREADABLE",
    guidance: repairAction(repair),
  });
}

export function spendingYesStation<const I extends string>(
  identity: I,
  planCommand: string,
) {
  const repair = `Run ${planCommand} to review the Plan, then run the yesCommand it shows.`;
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_YES_MISMATCH",
      "The yes does not match the current spending state and planned change, so nothing changed.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_YES_MISMATCH",
    guidance: repairAction(repair),
  });
}
