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
import type {
  SpendingMonthTotal,
  SpendingResetRun,
} from "../spending/rules.ts";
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

function formatResetRuns(
  runs: readonly SpendingResetRun[],
  notFinished: boolean,
): string {
  const fallback = notFinished ? "not finished" : "removed";
  return runs
    .map(
      (entry) => `${entry.run} (${entry.day}, ${entry.causeCode ?? fallback})`,
    )
    .join(", ");
}

function toResetOf(total: SpendingMonthTotal): {
  readonly runs: readonly SpendingResetRun[];
  readonly names: readonly string[];
  readonly notFinished: boolean;
  readonly fingerprint: string;
} {
  const notFinished = total.resetRuns.length === 0;
  const runs = notFinished ? total.openRuns : total.resetRuns;
  const names = runs.map((entry) => entry.run);
  return {
    runs,
    names,
    notFinished,
    fingerprint: resetPlanSha256(names, notFinished),
  };
}

export function spendingResetPlan(wiring: Wiring, catalogue: Catalogue) {
  return command({
    identity: planIdentity,
    route: ["spending", "reset", "plan"],
    summary:
      "Show the Plan for resetting the spending stop: the Runs that triggered it, or the one picture after a reset that was never finished (Run, day, cause code) and the fingerprint that says yes. Changes nothing.",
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
      const { runs, notFinished, fingerprint } = toResetOf(loaded.value);
      if (runs.length === 0)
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
      const what = notFinished
        ? `go on without ${formatResetRuns(runs, true)}, the one picture allowed after the last reset. Say yes only when no picture command is running. Its cost stays in the month's total, and its own meme make command can still finish it.`
        : `reset the spending stop after ${formatResetRuns(runs, false)}.`;
      return context.result(
        {
          commandIdentity: planIdentity,
          causeCode: "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
        },
        {
          message: `Plan: ${what} After resetting, one picture at a time is allowed until one finishes cleanly. Run the yesCommand to reset; nothing changed.`,
          data: {
            runs,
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
      readonly fromOrder: number;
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
  const toReset = toResetOf(fresh.value);
  if (toReset.runs.length === 0)
    return {
      kind: "refused",
      causeCode: "DOMAIN_SPENDING_REFUSED",
      message: "Pictures are not stopped, so no reset is needed.",
    };
  if (yes !== toReset.fingerprint)
    return {
      kind: "refused",
      causeCode: "DOMAIN_YES_MISMATCH",
      message:
        "Nothing changed: the stopped Runs changed before this command ran. Run spending reset plan for a fresh yes.",
    };
  const done = await resetSpending({
    catalogue,
    clock: wiring.clock,
    signal,
    runs: toReset.names,
    notFinished: toReset.notFinished,
    recordChange: (write) =>
      transaction.record("spending.reset", write, async () => {
        const back = await readSpendingMonth({
          catalogue,
          clock: wiring.clock,
        });
        return back.ok && toResetOf(back.value).runs.length === 0;
      }),
  });
  return done.ok
    ? { kind: "saved", fromOrder: done.value.fromOrder, runs: done.value.runs }
    : {
        kind: "refused",
        causeCode:
          done.causeCode === "DOMAIN_SPENDING_REFUSED"
            ? "DOMAIN_YES_MISMATCH"
            : done.causeCode,
        message: done.message,
      };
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
      const toReset = toResetOf(before.value);
      if (toReset.runs.length === 0)
        return refuse(
          "DOMAIN_SPENDING_REFUSED",
          "Pictures are not stopped, so no reset is needed.",
        );
      const expectedYes = toReset.fingerprint;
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
          facts: { runs: toReset.names.join(",") },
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
          message: `Spending stop reset after ${formatResetRuns(ending.runs, toReset.notFinished)}. One picture at a time is allowed until one finishes cleanly.`,
          data: {
            fromOrder: ending.fromOrder,
            runs: ending.runs,
          },
          transaction: proof,
          idempotencyKey,
        },
      );
    },
  });
}
