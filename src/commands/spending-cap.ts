import {
  changing,
  command,
  emptyInput,
  unchangedEffects,
} from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import type { stateAddon } from "agent-cli-kernel/addons/state";
import type { Catalogue } from "../catalogue/catalogue.ts";
import { changeSpendingCap } from "../spending/change.ts";
import { capPlanSha256, costToCents, parseCapCost } from "../spending/cost.ts";
import { costLabelOf, costTextOf, formatCostCents } from "../spending/rules.ts";
import { readSpendingCapState, readSpendingMonth } from "../spending/store.ts";
import { causeFrom, keepEnding } from "./change-ending.ts";
import {
  spendingOutcomeRefusal,
  spendingPlanError,
  spendingReadCause,
  spendingRefusedStation,
  spendingUnreadableStation,
  spendingYesFlag,
  spendingYesStation,
  unknownSpendingMessage,
} from "./spending-stations.ts";
import {
  coordinationStations,
  stepStation,
  successStation,
  unchangedStation,
} from "./stations.ts";
import type { Wiring } from "./wiring.ts";

const planIdentity = "agent-content-studio.spending-cap-plan";
const writeIdentity = "agent-content-studio.spending-cap";

const usdFlag = {
  name: "--usd",
  aliases: [],
  summary:
    "Monthly spending cap in US dollars: a plain decimal from 0 to 10000 with at most 2 decimal places.",
  required: true,
  repeatable: false,
  value: {
    kind: "string",
    minLength: 1,
    maxLength: 16,
    choices: null,
    pattern: null,
  },
} as const;

const yesFlag = spendingYesFlag(
  "Your yes: the fingerprint that spending cap plan gave for this exact cap change.",
);

function capLabel(cap: number | null): string {
  return cap === null ? "no cap" : costLabelOf(cap);
}

export function spendingCapPlan(wiring: Wiring, catalogue: Catalogue) {
  return command({
    identity: planIdentity,
    route: ["spending", "cap", "plan"],
    summary:
      "Show the Plan for changing the monthly spending cap: old cap, new cap, what is already spent and held this month, and the fingerprint that says yes. Changes nothing.",
    input: { ...emptyInput, options: [usdFlag] },
    capabilities: {},
    stations: [
      unchangedStation(planIdentity, "The spending cap Plan was made."),
      spendingRefusedStation(planIdentity),
      spendingUnreadableStation(planIdentity),
    ],
    run: async (input, context) => {
      const parsed = parseCapCost(input["--usd"]);
      if (!parsed.ok)
        return context.result(
          {
            commandIdentity: planIdentity,
            causeCode: "DOMAIN_SPENDING_REFUSED",
          },
          { message: parsed.message, data: null, effects: unchangedEffects },
        );
      const loaded = await readSpendingCapState({
        catalogue,
        clock: wiring.clock,
      });
      if (!loaded.ok) {
        const err = spendingPlanError(planIdentity, loaded);
        return context.result(err.key, err.body);
      }
      const current = loaded.value;
      const newCap = parsed.value;
      const fingerprint = capPlanSha256(current.cap, newCap);
      return context.result(
        {
          commandIdentity: planIdentity,
          causeCode: "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
        },
        {
          message: `Plan: change monthly spending cap from ${capLabel(current.cap)} to ${costLabelOf(newCap)}. In ${current.month}, ${formatCostCents(current.settleCost)} is spent and ${formatCostCents(current.reserveCost)} is held. Run the yesCommand to save it; nothing changed.`,
          data: {
            month: current.month,
            oldCapUsd: current.cap === null ? null : costTextOf(current.cap),
            oldCapUsCents:
              current.cap === null ? null : costToCents(current.cap),
            newCapUsd: costTextOf(newCap),
            newCapUsCents: costToCents(newCap),
            spentUsCents: costToCents(current.settleCost),
            heldUsCents: costToCents(current.reserveCost),
            totalUsCents: costToCents(current.totalCost),
            fingerprint,
            yesCommand: [
              "spending",
              "cap",
              "--usd",
              input["--usd"],
              "--yes",
              fingerprint,
            ],
          },
          effects: unchangedEffects,
        },
      );
    },
  });
}

type CapRefuseCause =
  | "DOMAIN_SPENDING_REFUSED"
  | "DOMAIN_SPENDING_UNREADABLE"
  | "DOMAIN_YES_MISMATCH"
  | "DOMAIN_CHANGE_HELD";

type CapWriteEnding =
  | { readonly kind: "not-run" }
  | { readonly kind: "threw"; readonly reason: string }
  | {
      readonly kind: "refused";
      readonly causeCode: CapRefuseCause;
      readonly message: string;
    }
  | {
      readonly kind: "saved";
      readonly oldCap: number | null;
      readonly newCap: number;
    };

async function applyCapInTransaction(input: {
  readonly transaction: {
    record<T>(
      effect: "spending.cap",
      op: () => Promise<T>,
      readBack: (result: T) => Promise<boolean>,
    ): Promise<T>;
  };
  readonly wiring: Wiring;
  readonly catalogue: Catalogue;
  readonly newCap: number;
  readonly yes: string;
  readonly signal: AbortSignal;
}): Promise<CapWriteEnding> {
  const { transaction, wiring, catalogue, newCap, yes, signal } = input;
  const fresh = await readSpendingCapState({ catalogue, clock: wiring.clock });
  if (!fresh.ok)
    return {
      kind: "refused",
      causeCode: spendingReadCause(fresh.causeCode),
      message: fresh.message,
    };
  if (yes !== capPlanSha256(fresh.value.cap, newCap))
    return {
      kind: "refused",
      causeCode: "DOMAIN_YES_MISMATCH",
      message:
        "Nothing changed: the monthly spending cap changed before this command ran. Run spending cap plan --usd <amount> for a fresh yes.",
    };
  let refusal: Extract<CapWriteEnding, { readonly kind: "refused" }> | null =
    null;
  await transaction.record(
    "spending.cap",
    async () => {
      const changed = await changeSpendingCap({
        catalogue,
        clock: wiring.clock,
        signal,
        newCap,
        oldCap: fresh.value.cap,
      });
      if (!changed.ok) {
        refusal = {
          kind: "refused",
          causeCode:
            changed.causeCode === "DOMAIN_SPENDING_REFUSED"
              ? "DOMAIN_YES_MISMATCH"
              : changed.causeCode,
          message: changed.message,
        };
        return false;
      }
      return true;
    },
    async (wrote) => {
      if (!wrote) return true;
      const back = await readSpendingMonth({ catalogue, clock: wiring.clock });
      return back.ok && back.value.cap === newCap;
    },
  );
  return refusal ?? { kind: "saved", oldCap: fresh.value.cap, newCap };
}

export function spendingCap(
  state: ReturnType<typeof stateAddon>,
  wiring: Wiring,
  catalogue: Catalogue,
) {
  const rerun =
    "spending cap plan --usd <amount>, then the yesCommand it shows";
  return changing({
    identity: writeIdentity,
    route: ["spending", "cap"],
    summary:
      "Change the monthly spending cap in US dollars, only with the yes from spending cap plan.",
    input: { ...emptyInput, options: [usdFlag, yesFlag] },
    capabilities: {},
    effectClass: "repository-local",
    effects: ["spending.cap"],
    ifNoResult: state.descriptor.ifNoResult,
    heldLockCause: "DOMAIN_CHANGE_HELD",
    unresolvedCaseCause: "DOMAIN_RUN_UNRESOLVED",
    stations: [
      successStation(writeIdentity, "The monthly spending cap was saved."),
      spendingRefusedStation(writeIdentity),
      spendingUnreadableStation(writeIdentity),
      spendingYesStation(writeIdentity, "spending cap plan --usd <amount>"),
      stepStation(writeIdentity),
      ...coordinationStations(writeIdentity, rerun),
    ],
    run: async (input, context) => {
      const refuse = (
        causeCode:
          | CapRefuseCause
          | "DOMAIN_STEP_FAILED"
          | "DOMAIN_RUN_UNRESOLVED"
          | "DOMAIN_STATE_UNAVAILABLE",
        message: string,
      ) =>
        context.result(
          { commandIdentity: writeIdentity, causeCode },
          { message, data: null, effects: unchangedEffects },
        );
      const parsed = parseCapCost(input["--usd"]);
      if (!parsed.ok) return refuse("DOMAIN_SPENDING_REFUSED", parsed.message);
      const newCap = parsed.value;
      const before = await readSpendingCapState({
        catalogue,
        clock: wiring.clock,
      });
      if (!before.ok)
        return refuse(spendingReadCause(before.causeCode), before.message);
      if (input["--yes"] !== capPlanSha256(before.value.cap, newCap))
        return refuse(
          "DOMAIN_YES_MISMATCH",
          "Nothing changed: --yes does not match the current spending cap and requested amount. Run spending cap plan --usd <amount> for a fresh yes.",
        );
      const work = keepEnding<CapWriteEnding>(causeFrom);
      const outcome = await state.transaction(
        context.state,
        {
          command: writeIdentity,
          scope: { resources: [{ resource: "spending", key: "cap" }] },
          facts: { newCapUsd: costTextOf(newCap) },
          supersedeUnresolved: true,
        },
        (transaction) =>
          work.run(() =>
            applyCapInTransaction({
              transaction,
              wiring,
              catalogue,
              newCap,
              yes: input["--yes"],
              signal: context.signal,
            }),
          ),
      );
      const ending = work.result();
      const earlyRefusal = spendingOutcomeRefusal(
        outcome,
        ending,
        "the change did not start",
      );
      if (earlyRefusal !== null)
        return refuse(earlyRefusal.causeCode, earlyRefusal.message);
      if (outcome.kind !== "ran")
        return refuse("DOMAIN_STATE_UNAVAILABLE", "Nothing changed.");
      const { proof } = outcome;
      const idempotencyKey = `spending-cap:${costTextOf(newCap)}`;
      if (proof.transactionState !== "completed" || ending.kind !== "saved")
        return context.result(
          {
            commandIdentity: writeIdentity,
            causeCode: "DOMAIN_CHANGE_UNCONFIRMED",
          },
          {
            message: unknownSpendingMessage(
              "Changing the monthly spending cap",
              outcome,
              ending,
              rerun,
            ),
            data: null,
            transaction: proof,
            idempotencyKey,
          },
        );
      return context.result(
        {
          commandIdentity: writeIdentity,
          causeCode: "SUCCESS_COMPLETED" satisfies keyof typeof commonCauses,
        },
        {
          message: `Monthly spending cap changed from ${capLabel(ending.oldCap)} to ${costLabelOf(ending.newCap)}.`,
          data: {
            oldCapUsd:
              ending.oldCap === null ? null : costTextOf(ending.oldCap),
            oldCapUsCents:
              ending.oldCap === null ? null : costToCents(ending.oldCap),
            newCapUsd: costTextOf(ending.newCap),
            newCapUsCents: costToCents(ending.newCap),
          },
          transaction: proof,
          idempotencyKey,
        },
      );
    },
  });
}
