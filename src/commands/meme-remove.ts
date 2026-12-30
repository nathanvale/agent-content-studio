import {
  changing,
  emptyInput,
  station,
  unchangedEffects,
} from "agent-cli-kernel";
import type { commonCauses, RecordedEffect } from "agent-cli-kernel";
import type { stateAddon } from "agent-cli-kernel/addons/state";
import { ArtifactKey, type RunKey } from "../artifact/rules.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import { causes } from "./causes.ts";
import { causeFrom, keepEnding, stateText } from "./change-ending.ts";
import { runArgument } from "./meme-flags.ts";
import { keepForRemove, studioForRemove } from "./meme-remove-checks.ts";
import { removeEffects, type RemoveEffect } from "./meme-remove-step.ts";
import { oneTryFlag } from "./meme-remove-plan.ts";
import { runMemeRemove, type RemoveEnding } from "./meme-remove-run.ts";
import {
  inspectRemoveRuns,
  type ActiveTryPlan,
  type RemoveRunsCause,
  type RemoveRunsPlan,
} from "./meme-remove-runs.ts";
import {
  formatRemoveUnchanged,
  formatRemoveMessage,
  type RemoveReport,
} from "./meme-remove-text.ts";
import {
  imageStudioStation,
  memeRunStation,
  runRecordStation,
  runUnknownStation,
} from "./meme-stations.ts";
import { coordinationCause } from "./preflight.ts";
import {
  spendingRefusedStation,
  spendingUnreadableStation,
} from "./spending-stations.ts";
import {
  coordinationStations,
  keepRefusedStation,
  partialStation,
  repairAction,
  stateUnreadableStation,
  stepStation,
  successStation,
  unchangedStation,
  words,
} from "./stations.ts";
import type { Wiring } from "./wiring.ts";

const writeIdentity = "agent-content-studio.meme-remove";
const rerun = "the same meme remove command";

const removeYesFlag = {
  name: "--yes",
  aliases: [],
  summary:
    "Your yes: the fingerprint that meme remove plan gave for this exact scope and set of copies.",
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

function removeYesStation() {
  const repair =
    "Run meme remove plan with this Run key, review the Plan, then run the yesCommand it shows.";
  return station(causes, {
    ...words(
      writeIdentity,
      "DOMAIN_YES_MISMATCH",
      "The --yes fingerprint does not match the current tries and copies in scope, so nothing changed.",
      repair,
    ),
    commandIdentity: writeIdentity,
    causeCode: "DOMAIN_YES_MISMATCH",
    guidance: repairAction(repair),
  });
}

type RemoveRefuseCause =
  | RemoveRunsCause
  | "DOMAIN_YES_MISMATCH"
  | "DOMAIN_ADAPTER_MISSING"
  | "DOMAIN_KEEP_REFUSED"
  | "DOMAIN_SPENDING_REFUSED"
  | "DOMAIN_SPENDING_UNREADABLE"
  | "DOMAIN_STEP_FAILED"
  | "DOMAIN_CHANGE_HELD"
  | "DOMAIN_RUN_UNRESOLVED"
  | "DOMAIN_STATE_UNAVAILABLE";

function lockedResourcesFor(plan: RemoveRunsPlan) {
  return plan.tries.flatMap((entry) => {
    const key = ArtifactKey.forRun(entry.run).text;
    return [
      { resource: "artifact", key },
      { resource: "reaction", key: `${key}.sender` },
      { resource: "reaction", key: `${key}.recipient` },
      { resource: "reaction", key: `${key}.running-gag` },
    ];
  });
}

function unfinishedRepair(
  state: ReturnType<typeof stateAddon>,
  outcome: { readonly kind: string; readonly operationId?: string },
  meme: RunKey,
): string {
  if (outcome.kind !== "unresolved-case") return "";
  const report = state.report();
  const entry = report.ok
    ? report.unfinished.find((item) => item.operationId === outcome.operationId)
    : undefined;
  if (entry === undefined) return "";
  const earlier = entry.commandIdentity
    .replace("agent-content-studio.", "")
    .replaceAll("-", " ");
  return ` It is an earlier ${earlier} for ${meme.text}. Run that same ${earlier} command again, and when it finishes, run meme remove plan ${meme.text} for a fresh yes. When it cannot finish, this meme cannot be removed yet.`;
}

function removedView(report: RemoveReport) {
  const { target, meme, onlyThisTry, runs } = report;
  const { removed, left, cannotReach, warnings } = report;
  return {
    target,
    meme,
    onlyThisTry,
    runs,
    removed,
    left,
    cannotReach,
    warnings,
  };
}

function nothingRemovedRefusal(
  target: string,
  ending: RemoveEnding,
): { readonly causeCode: RemoveRefuseCause; readonly message: string } {
  if (ending.kind === "refused") return ending;
  const reason =
    ending.kind === "threw" ? ending.reason : "the removal did not start";
  return {
    causeCode: "DOMAIN_STEP_FAILED",
    message: `Nothing was removed for ${target}: ${reason}.`,
  };
}

function notFinishedMessage(
  plan: RemoveRunsPlan,
  ending: RemoveEnding,
  stateNote: (reason: string) => string,
): string {
  if (ending.kind === "stopped") return formatRemoveMessage(ending.report);
  const reason = ending.kind === "threw" ? `: ${ending.reason}` : "";
  return `Removal of ${plan.target.text} is not finished${reason}.${stateNote(reason)} Finish with: ${plan.yesCommand.join(" ")}.`;
}

export function memeRemove(
  state: ReturnType<typeof stateAddon>,
  wiring: Wiring,
  catalogue: Catalogue,
) {
  return changing({
    identity: writeIdentity,
    route: ["meme", "remove"],
    summary:
      "Remove a meme or one try from Drive (to Drive's bin), private Reactions, the image Studio and user state, shrinking its Run record, only with the yes from meme remove plan.",
    input: {
      ...emptyInput,
      arguments: [runArgument],
      options: [oneTryFlag, removeYesFlag],
    },
    capabilities: { programs: true },
    effectClass: "external",
    effects: removeEffects,
    ifNoResult: state.descriptor.ifNoResult,
    heldLockCause: "DOMAIN_CHANGE_HELD",
    unresolvedCaseCause: "DOMAIN_RUN_UNRESOLVED",
    stations: [
      successStation(writeIdentity, "The meme copies were removed."),
      unchangedStation(
        writeIdentity,
        "Every try in scope was already removed, so nothing changed.",
      ),
      memeRunStation(writeIdentity),
      runUnknownStation(writeIdentity),
      runRecordStation(writeIdentity),
      removeYesStation(),
      imageStudioStation(writeIdentity),
      keepRefusedStation(writeIdentity),
      spendingRefusedStation(writeIdentity),
      spendingUnreadableStation(writeIdentity),
      stateUnreadableStation(writeIdentity),
      stepStation(writeIdentity),
      partialStation(writeIdentity, rerun),
      ...coordinationStations(writeIdentity, rerun),
    ],
    run: async (input, context) => {
      const refuse = (causeCode: RemoveRefuseCause, message: string) =>
        context.result(
          { commandIdentity: writeIdentity, causeCode },
          { message, data: null, effects: unchangedEffects },
        );
      const onlyThisTry = input["--only-this-try"] === true;
      const inspected = await inspectRemoveRuns(
        wiring,
        catalogue,
        input.run,
        onlyThisTry,
      );
      if (!inspected.ok) return refuse(inspected.causeCode, inspected.message);
      const { plan } = inspected;
      if (!plan.alreadyComplete && input["--yes"] !== plan.fingerprint)
        return refuse(
          "DOMAIN_YES_MISMATCH",
          `Nothing changed: --yes does not match the current scope and copies for ${plan.target.text}. Run meme remove plan ${input.run}${onlyThisTry ? " --only-this-try" : ""} for a fresh yes.`,
        );
      const activeTries: readonly ActiveTryPlan[] = plan.tries.flatMap(
        (entry) => (entry.kind === "active" ? [entry] : []),
      );
      const studio = await studioForRemove(
        wiring.ports.imageStudio,
        activeTries,
      );
      if (!studio.ok) return refuse(studio.causeCode, studio.message);
      const keepEffect: { current: RecordedEffect<RemoveEffect> | undefined } =
        { current: undefined };
      const keep = await keepForRemove(
        wiring.ports.keep,
        context.programs,
        keepEffect,
        activeTries,
      );
      if (!keep.ok) return refuse(keep.causeCode, keep.message);
      const lockedRuns = plan.tries.map((entry) => entry.run.text);
      const work = keepEnding<RemoveEnding>(causeFrom);
      const outcome = await state.transaction(
        context.state,
        {
          command: writeIdentity,
          scope: { resources: lockedResourcesFor(plan) },
          facts: {
            target: plan.target.text,
            runs: lockedRuns,
            onlyThisTry: plan.onlyThisTry,
          },
          supersedeUnresolved: true,
        },
        (transaction) =>
          work.run(() =>
            runMemeRemove(transaction, {
              wiring,
              catalogue,
              studio: studio.port,
              keep: keep.port,
              keepEffect,
              targetRaw: input.run,
              onlyThisTry,
              yes: input["--yes"],
              lockedRuns,
              signal: context.signal,
            }),
          ),
      );
      if (outcome.kind !== "ran") {
        const refused = coordinationCause(outcome);
        const repair = unfinishedRepair(state, outcome, plan.meme);
        return refuse(
          refused.causeCode,
          `Nothing was removed for ${plan.target.text}. ${refused.message}${repair}`,
        );
      }
      const { proof } = outcome;
      const ending = work.result();
      const idempotency = { idempotencyKey: plan.fingerprint };
      if (proof.transactionState === "unchanged" && ending.kind === "done")
        return context.result(
          {
            commandIdentity: writeIdentity,
            causeCode: "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
          },
          {
            message: formatRemoveUnchanged(ending.report),
            data: removedView(ending.report),
            transaction: proof,
          },
        );
      if (proof.transactionState === "unchanged") {
        const refused = nothingRemovedRefusal(plan.target.text, ending);
        return refuse(refused.causeCode, refused.message);
      }
      if (proof.transactionState === "completed" && ending.kind === "done")
        return context.result(
          {
            commandIdentity: writeIdentity,
            causeCode: "SUCCESS_COMPLETED" satisfies keyof typeof commonCauses,
          },
          {
            message: formatRemoveMessage(ending.report),
            data: removedView(ending.report),
            transaction: proof,
            ...idempotency,
          },
        );
      return context.result(
        {
          commandIdentity: writeIdentity,
          causeCode:
            proof.transactionState === "partially-completed"
              ? "DOMAIN_CHANGE_PARTIAL"
              : "DOMAIN_CHANGE_UNCONFIRMED",
        },
        {
          message: notFinishedMessage(plan, ending, (reason) =>
            stateText(outcome, reason),
          ),
          data: null,
          transaction: proof,
          ...idempotency,
        },
      );
    },
  });
}
