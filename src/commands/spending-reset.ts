import {
  changing,
  command,
  emptyInput,
  unchangedEffects,
} from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import type { stateAddon } from "agent-cli-kernel/addons/state";
import type { Catalogue } from "../catalogue/catalogue.ts";
import { resetSpending } from "../spending/change.ts";
import { resetPlanSha256 } from "../spending/cost.ts";
import type { SpendingResetRun } from "../spending/rules.ts";
import { readSpendingMonth } from "../spending/store.ts";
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

const planIdentity = "agent-content-studio.spending-reset-plan";
const writeIdentity = "agent-content-studio.spending-reset";

const yesFlag = spendingYesFlag(
  "Your yes: the fingerprint that spending reset plan gave for these stopped Runs.",
);

function formatResetRuns(runs: readonly SpendingResetRun[]): string {
  return runs
    .map(
      (entry) => `${entry.run} (${entry.day}, ${entry.causeCode ?? "unknown"})`,
    )
    .join(", ");
}

export function spendingResetPlan(wiring: Wiring, catalogue: Catalogue) {
  return command({
    identity: planIdentity,
    route: ["spending", "reset", "plan"],
    summary:
      "Show the Plan for resetting the spending stop: the Runs that triggered it (Run, day, cause code) and the fingerprint that says yes. Changes nothing.",
    input: emptyInput,
    capabilities: {},
    stations: [
      unchangedStation(planIdentity, "The spending reset Plan was made."),
      spendingRefusedStation(planIdentity),
      spendingUnreadableStation(planIdentity),
    ],
    run: async (_input, context) => {
      const loaded = await readSpendingMonth({
        catalogue,
        clock: wiring.clock,
      });
      if (!loaded.ok) {
        const err = spendingPlanError(planIdentity, loaded);
        return context.result(err.key, err.body);
      }
      const { resetRuns } = loaded.value;
      if (resetRuns.length === 0)
        return context.result(
          {
            commandIdentity: planIdentity,
            causeCode: "DOMAIN_SPENDING_REFUSED",
          },
          {
            message: "Pictures are not stopped, so no reset is needed.",
            data: null,
            effects: unchangedEffects,
          },
        );
      const fingerprint = resetPlanSha256(resetRuns.map((entry) => entry.run));
      return context.result(
        {
          commandIdentity: planIdentity,
          causeCode: "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
        },
        {
          message: `Plan: reset the spending stop after ${formatResetRuns(resetRuns)}. After resetting, one picture at a time is allowed until one finishes cleanly. Run the yesCommand to reset; nothing changed.`,
          data: {
            runs: resetRuns,
            fingerprint,
            yesCommand: ["spending", "reset", "--yes", fingerprint],
          },
          effects: unchangedEffects,
        },
      );
    },
  });
}

type ResetRefuseCause =
  | "DOMAIN_SPENDING_REFUSED"
  | "DOMAIN_SPENDING_UNREADABLE"
  | "DOMAIN_YES_MISMATCH"
  | "DOMAIN_CHANGE_HELD";

type ResetWriteEnding =
  | { readonly kind: "not-run" }
  | { readonly kind: "threw"; readonly reason: string }
  | {
      readonly kind: "refused";
      readonly causeCode: ResetRefuseCause;
      readonly message: string;
    }
  | {
      readonly kind: "saved";
      readonly fromCount: number;
      readonly runs: readonly SpendingResetRun[];
    };

async function applyResetInTransaction(input: {
  readonly transaction: {
    record<T>(
      effect: "spending.reset",
      op: () => Promise<T>,
      readBack: (result: T) => Promise<boolean>,
    ): Promise<T>;
  };
  readonly wiring: Wiring;
  readonly catalogue: Catalogue;
  readonly yes: string;
  readonly signal: AbortSignal;
}): Promise<ResetWriteEnding> {
  const { transaction, wiring, catalogue, yes, signal } = input;
  const fresh = await readSpendingMonth({ catalogue, clock: wiring.clock });
  if (!fresh.ok)
    return {
      kind: "refused",
      causeCode: spendingReadCause(fresh.causeCode),
      message: fresh.message,
    };
  if (fresh.value.resetRuns.length === 0)
    return {
      kind: "refused",
      causeCode: "DOMAIN_SPENDING_REFUSED",
      message: "Pictures are not stopped, so no reset is needed.",
    };
  const freshNames = fresh.value.resetRuns.map((entry) => entry.run);
  if (yes !== resetPlanSha256(freshNames))
    return {
      kind: "refused",
      causeCode: "DOMAIN_YES_MISMATCH",
      message:
        "Nothing changed: the stopped Runs changed before this command ran. Run spending reset plan for a fresh yes.",
    };
  let saved: Extract<ResetWriteEnding, { readonly kind: "saved" }> | null =
    null;
  let refusal: Extract<ResetWriteEnding, { readonly kind: "refused" }> | null =
    null;
  await transaction.record(
    "spending.reset",
    async () => {
      const done = await resetSpending({
        catalogue,
        clock: wiring.clock,
        signal,
        runs: freshNames,
      });
      if (!done.ok) {
        refusal = {
          kind: "refused",
          causeCode:
            done.causeCode === "DOMAIN_SPENDING_REFUSED"
              ? "DOMAIN_YES_MISMATCH"
              : done.causeCode,
          message: done.message,
        };
        return false;
      }
      saved = {
        kind: "saved",
        fromCount: done.value.fromCount,
        runs: done.value.runs,
      };
      return true;
    },
    async (wrote) => {
      if (!wrote) return true;
      const back = await readSpendingMonth({ catalogue, clock: wiring.clock });
      return back.ok && back.value.resetRuns.length === 0;
    },
  );
  if (refusal !== null) return refusal;
  return (
    saved ?? {
      kind: "refused",
      causeCode: "DOMAIN_SPENDING_REFUSED",
      message: "Pictures are not stopped, so no reset is needed.",
    }
  );
}

export function spendingReset(
  state: ReturnType<typeof stateAddon>,
  wiring: Wiring,
  catalogue: Catalogue,
) {
  const rerun = "spending reset plan, then the yesCommand it shows";
  return changing({
    identity: writeIdentity,
    route: ["spending", "reset"],
    summary:
      "Reset the spending stop after repeated failures, only with the yes from spending reset plan.",
    input: { ...emptyInput, options: [yesFlag] },
    capabilities: {},
    effectClass: "repository-local",
    effects: ["spending.reset"],
    ifNoResult: state.descriptor.ifNoResult,
    heldLockCause: "DOMAIN_CHANGE_HELD",
    unresolvedCaseCause: "DOMAIN_RUN_UNRESOLVED",
    stations: [
      successStation(writeIdentity, "The spending stop was reset."),
      spendingRefusedStation(writeIdentity),
      spendingUnreadableStation(writeIdentity),
      spendingYesStation(writeIdentity, "spending reset plan"),
      stepStation(writeIdentity),
      ...coordinationStations(writeIdentity, rerun),
    ],
    run: async (input, context) => {
      const refuse = (
        causeCode:
          | ResetRefuseCause
          | "DOMAIN_STEP_FAILED"
          | "DOMAIN_RUN_UNRESOLVED"
          | "DOMAIN_STATE_UNAVAILABLE",
        message: string,
      ) =>
        context.result(
          { commandIdentity: writeIdentity, causeCode },
          { message, data: null, effects: unchangedEffects },
        );
      const before = await readSpendingMonth({
        catalogue,
        clock: wiring.clock,
      });
      if (!before.ok)
        return refuse(spendingReadCause(before.causeCode), before.message);
      const { resetRuns } = before.value;
      if (resetRuns.length === 0)
        return refuse(
          "DOMAIN_SPENDING_REFUSED",
          "Pictures are not stopped, so no reset is needed.",
        );
      const runNames = resetRuns.map((entry) => entry.run);
      const expectedYes = resetPlanSha256(runNames);
      if (input["--yes"] !== expectedYes)
        return refuse(
          "DOMAIN_YES_MISMATCH",
          "Nothing changed: --yes does not match the Runs that stopped pictures. Run spending reset plan for a fresh yes.",
        );
      const work = keepEnding<ResetWriteEnding>(causeFrom);
      const outcome = await state.transaction(
        context.state,
        {
          command: writeIdentity,
          scope: { resources: [{ resource: "spending", key: "reset" }] },
          facts: { runs: runNames.join(",") },
          supersedeUnresolved: true,
        },
        (transaction) =>
          work.run(() =>
            applyResetInTransaction({
              transaction,
              wiring,
              catalogue,
              yes: input["--yes"],
              signal: context.signal,
            }),
          ),
      );
      const ending = work.result();
      const earlyRefusal = spendingOutcomeRefusal(
        outcome,
        ending,
        "the reset did not start",
      );
      if (earlyRefusal !== null)
        return refuse(earlyRefusal.causeCode, earlyRefusal.message);
      if (outcome.kind !== "ran")
        return refuse("DOMAIN_STATE_UNAVAILABLE", "Nothing changed.");
      const { proof } = outcome;
      const idempotencyKey = `spending-reset:${expectedYes}`;
      if (proof.transactionState !== "completed" || ending.kind !== "saved")
        return context.result(
          {
            commandIdentity: writeIdentity,
            causeCode: "DOMAIN_CHANGE_UNCONFIRMED",
          },
          {
            message: unknownSpendingMessage(
              "Resetting the spending stop",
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
          message: `Spending stop reset after ${formatResetRuns(ending.runs)}. One picture at a time is allowed until one finishes cleanly.`,
          data: {
            fromOrder: ending.fromCount,
            runs: ending.runs,
          },
          transaction: proof,
          idempotencyKey,
        },
      );
    },
  });
}
