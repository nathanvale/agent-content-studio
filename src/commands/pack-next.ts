import { changing, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import type { stateAddon } from "agent-cli-kernel/addons/state";
import { codeOf } from "../shared/remove-path.ts";
import { keepEnding, stateText } from "./change-ending.ts";
import {
  NextProblem,
  hasNextVersions,
  changedVersions,
  jsonPathOf,
  writeNextVersions,
} from "./pack-next-write.ts";
import type { NextVersion, SourceVersion } from "./pack-next-write.ts";
import {
  nextVersionsView,
  nextVersionsText,
  lookFirstText,
  packArgument,
  resolveNextPlan,
} from "./pack-next-plan.ts";
import {
  packNextStation,
  packDoubtStation,
  packYesStation,
} from "./pack-next-stations.ts";
import { coordinationCause } from "./preflight.ts";
import {
  coordinationStations,
  partialStation,
  stepStation,
  successStation,
  unchangedStation,
} from "./stations.ts";
import type { Wiring } from "./wiring.ts";

const identity = "agent-content-studio.pack-next";
const rerun = "pack next plan, then the yesCommand it shows";

const yesFlag = {
  name: "--yes",
  aliases: [],
  summary:
    "Your yes: the fingerprint that pack next plan gave for this exact change.",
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

type NextEnding =
  | { readonly kind: "not-run" }
  | { readonly kind: "threw"; readonly reason: string }
  | { readonly kind: "stale" }
  | { readonly kind: "done" };

function editedText(edited: readonly SourceVersion[], next: string): string {
  return edited.length === 0
    ? ""
    : ` Changed or gone since your yes, and not in the new version: ${edited.map(({ part, from }) => jsonPathOf(part, from)).join(", ")}. Whatever is there now is untouched; copy what you need into ${next} or the new Archetype by hand.`;
}

function endingFrom(error: unknown): NextEnding {
  return {
    kind: "threw",
    reason:
      error instanceof NextProblem
        ? error.message
        : `a step failed (${codeOf(error) ?? "error"})`,
  };
}

export function packNext(state: ReturnType<typeof stateAddon>, wiring: Wiring) {
  return changing({
    identity,
    route: ["pack", "next"],
    summary:
      "Make the next version of a private Pack beside the one you have, and a next version of each private Archetype in use that names it, only with the yes from pack next plan. It writes new files only, and never changes, moves or removes your files.",
    input: { ...emptyInput, arguments: [packArgument], options: [yesFlag] },
    capabilities: {},
    effectClass: "repository-local",
    effects: ["next.1-pack", "next.2-archetypes"],
    ifNoResult: state.descriptor.ifNoResult,
    heldLockCause: "DOMAIN_CHANGE_HELD",
    unresolvedCaseCause: "DOMAIN_RUN_UNRESOLVED",
    stations: [
      successStation(identity, "The next version was made."),
      unchangedStation(identity, "The next version was already there."),
      packNextStation(identity),
      packYesStation(identity),
      stepStation(identity),
      partialStation(identity, rerun),
      packDoubtStation(identity),
      ...coordinationStations(identity, rerun).filter(
        (entry) => entry.causeCode !== "DOMAIN_CHANGE_UNCONFIRMED",
      ),
    ],
    run: async (input, context) => {
      const refuse = (
        causeCode:
          | "DOMAIN_PACK_UNREADABLE"
          | "DOMAIN_YES_MISMATCH"
          | "DOMAIN_STEP_FAILED"
          | "DOMAIN_CHANGE_HELD"
          | "DOMAIN_RUN_UNRESOLVED"
          | "DOMAIN_STATE_UNAVAILABLE",
        message: string,
      ) =>
        context.result(
          { commandIdentity: identity, causeCode },
          { message, data: null, effects: unchangedEffects },
        );
      const resolved = resolveNextPlan(wiring, input.pack);
      if (!resolved.ok)
        return refuse(
          "DOMAIN_PACK_UNREADABLE",
          `${resolved.cause}. ${resolved.repair}`,
        );
      const { folder, plan } = resolved.value;
      const stale = `Nothing was changed: --yes does not match the private folder as it is now. Run pack next plan ${plan.from} for a fresh yes.`;
      if (input["--yes"] !== plan.fingerprint)
        return refuse("DOMAIN_YES_MISMATCH", stale);
      const work = keepEnding<NextEnding>(endingFrom);
      const outcome = await state.transaction(
        context.state,
        {
          command: identity,
          scope: { resources: [{ resource: "pack", key: "private-folder" }] },
          facts: { pack: plan.from, next: plan.to },
          supersedeUnresolved: true,
        },
        (transaction) =>
          work.run(async () => {
            const fresh = resolveNextPlan(wiring, input.pack);
            if (!fresh.ok || fresh.value.plan.fingerprint !== plan.fingerprint)
              return { kind: "stale" };
            const write = (
              effect: "next.1-pack" | "next.2-archetypes",
              files: readonly NextVersion[],
            ) =>
              files.length === 0
                ? transaction.notNeeded({
                    effect,
                    reason: "No new file is needed here.",
                  })
                : transaction.record(
                    effect,
                    () => {
                      writeNextVersions(folder, files);
                      return Promise.resolve(true);
                    },
                    () => Promise.resolve(hasNextVersions(folder, files)),
                  );
            await write("next.1-pack", plan.packFiles);
            await write("next.2-archetypes", plan.archetypeFiles);
            return { kind: "done" };
          }),
      );
      if (outcome.kind !== "ran") {
        const refused = coordinationCause(outcome);
        return refuse(
          refused.causeCode,
          `Nothing was changed for ${plan.from}. ${refused.message}`,
        );
      }
      const { proof } = outcome;
      const edited = changedVersions(folder, [
        plan.source,
        ...plan.archetypeFiles,
      ]);
      const editedMeanwhile = edited.map(({ part, from }) =>
        jsonPathOf(part, from),
      );
      const ending = work.result();
      const reason = ending.kind === "threw" ? ending.reason : "";
      if (proof.transactionState === "unchanged" && ending.kind === "done")
        return context.result(
          {
            commandIdentity: identity,
            causeCode: "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
          },
          {
            message: `Nothing was written: ${nextVersionsText(plan)}.${editedText(edited, plan.to)}${lookFirstText(plan)} Make your next edits in ${plan.to}.`,
            data: {
              pack: plan.from,
              next: plan.to,
              newFiles: [],
              editedMeanwhile,
            },
            transaction: proof,
          },
        );
      if (proof.transactionState === "unchanged")
        return ending.kind === "stale"
          ? refuse("DOMAIN_YES_MISMATCH", stale)
          : refuse(
              "DOMAIN_STEP_FAILED",
              `Nothing was changed for ${plan.from}: ${reason === "" ? "the change did not start" : reason}.`,
            );
      const idempotency = { idempotencyKey: plan.fingerprint };
      if (proof.transactionState === "completed")
        return context.result(
          {
            commandIdentity: identity,
            causeCode: "SUCCESS_COMPLETED" satisfies keyof typeof commonCauses,
          },
          {
            message: `Done: ${nextVersionsText(plan)}. This command changed none of the files you had.${editedText(edited, plan.to)}${lookFirstText(plan)} Make your next edits in ${plan.to}.`,
            data: {
              pack: plan.from,
              next: plan.to,
              newFiles: nextVersionsView(plan),
              notChecked: plan.notChecked,
              editedMeanwhile,
            },
            transaction: proof,
            ...idempotency,
          },
        );
      return context.result(
        {
          commandIdentity: identity,
          causeCode:
            proof.transactionState === "partially-completed"
              ? "DOMAIN_CHANGE_PARTIAL"
              : "DOMAIN_CHANGE_UNCONFIRMED",
        },
        {
          message: `The next version of ${plan.from} is not finished${reason === "" ? "" : `: ${reason}`}.${stateText(outcome, reason)} This command changed none of the files you had. Run ${rerun}; it uses what was already saved, or skips to the next free number.`,
          data: null,
          transaction: proof,
          ...idempotency,
        },
      );
    },
  });
}
