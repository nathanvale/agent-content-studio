import { join } from "node:path";
import {
  changing,
  emptyInput,
  station,
  unchangedEffects,
} from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import type { stateAddon } from "agent-cli-kernel/addons/state";
import type { ArtifactKey } from "../artifact/rules.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import { reactionFolderBlock } from "../reaction/folder-check.ts";
import { readReactionSlot, writeReaction } from "../reaction/folder.ts";
import { reactionPlanSha256Of, reactionValueOf } from "../reaction/rules.ts";
import type { Reaction, ReactionValue } from "../reaction/rules.ts";
import { causes } from "./causes.ts";
import { causeFrom, keepEnding, stateText } from "./change-ending.ts";
import { memeRunFrom, runArgument } from "./meme-flags.ts";
import {
  findReactionMeme,
  resolveReactionPlan,
  reactionFolderRefusal,
  reactionPlanFlags,
  reactionSummaryOf,
  reactionViewOf,
} from "./meme-reaction-plan.ts";
import type { ReactionPlanCause } from "./meme-reaction-plan.ts";
import { runRemoveRefusal } from "./meme-remove-text.ts";
import {
  memeRunStation,
  reactionFolderStation,
  reactionNotFinalStation,
  reactionRefusedStation,
  runRecordStation,
  runUnknownStation,
} from "./meme-stations.ts";
import { coordinationCause } from "./preflight.ts";
import {
  folderBlockRefusal,
  privateFolderSettingRefusal,
} from "./private-folder-settings.ts";
import {
  coordinationStations,
  repairAction,
  stateUnreadableStation,
  stepStation,
  successStation,
  words,
} from "./stations.ts";
import type { Wiring } from "./wiring.ts";

const writeIdentity = "agent-content-studio.meme-reaction";

const yesFlag = {
  name: "--yes",
  aliases: [],
  summary:
    "Your yes: the fingerprint that meme reaction plan gave for this exact change.",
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

const reactionWriteFlags = [...reactionPlanFlags, yesFlag] as const;

function reactionYesStation<const I extends string>(identity: I) {
  const repair =
    "Run meme reaction plan with this Run key, review the Plan, then run the yesCommand it shows.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_YES_MISMATCH",
      "The yes does not match the current Reaction, planned change and private folder, so nothing was written.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_YES_MISMATCH",
    guidance: repairAction(repair),
  });
}

function reactionToRecord(
  artifact: ArtifactKey,
  imageSha256: string,
  next: ReactionValue,
): Reaction {
  return next.kind === "running-gag"
    ? {
        kind: "running-gag",
        version: 1,
        artifact,
        imageSha256,
        runningGag: next.runningGag,
      }
    : {
        kind: "person",
        version: 1,
        artifact,
        imageSha256,
        from: next.from,
        choice: next.choice,
        words: next.words,
      };
}

type ReactionWriteEnding =
  | { readonly kind: "not-run" }
  | { readonly kind: "threw"; readonly reason: string }
  | {
      readonly kind: "refused";
      readonly causeCode:
        | ReactionPlanCause
        | "DOMAIN_RUN_USED"
        | "DOMAIN_YES_MISMATCH";
      readonly message: string;
    }
  | { readonly kind: "saved" };

export function memeReaction(
  state: ReturnType<typeof stateAddon>,
  wiring: Wiring,
  catalogue: Catalogue,
) {
  const rerun = "meme reaction plan, then the yesCommand it shows";
  return changing({
    identity: writeIdentity,
    route: ["meme", "reaction"],
    summary:
      "Record a Reaction or running gag for a final meme in the private folder, only with the yes from meme reaction plan.",
    input: {
      ...emptyInput,
      arguments: [runArgument],
      options: reactionWriteFlags,
    },
    capabilities: {},
    effectClass: "repository-local",
    effects: ["reaction.write"],
    ifNoResult: state.descriptor.ifNoResult,
    heldLockCause: "DOMAIN_CHANGE_HELD",
    unresolvedCaseCause: "DOMAIN_RUN_UNRESOLVED",
    stations: [
      successStation(writeIdentity, "The Reaction was recorded."),
      reactionRefusedStation(writeIdentity),
      memeRunStation(writeIdentity),
      runUnknownStation(writeIdentity),
      runRecordStation(writeIdentity),
      reactionNotFinalStation(writeIdentity),
      stateUnreadableStation(writeIdentity),
      reactionFolderStation(writeIdentity),
      reactionYesStation(writeIdentity),
      stepStation(writeIdentity),
      ...coordinationStations(writeIdentity, rerun),
    ],
    run: async (input, context) => {
      const refuse = (
        causeCode:
          | ReactionPlanCause
          | "DOMAIN_RUN_USED"
          | "DOMAIN_YES_MISMATCH"
          | "DOMAIN_STEP_FAILED"
          | "DOMAIN_CHANGE_HELD"
          | "DOMAIN_RUN_UNRESOLVED"
          | "DOMAIN_STATE_UNAVAILABLE",
        message: string,
      ) =>
        context.result(
          { commandIdentity: writeIdentity, causeCode },
          { message, data: null, effects: unchangedEffects },
        );
      const parsedRun = memeRunFrom(input.run);
      if (parsedRun.ok) {
        const removal = await runRemoveRefusal(
          catalogue,
          parsedRun.run,
          `Meme Run ${parsedRun.run.text}`,
        );
        if (removal !== null) return refuse(removal.causeCode, removal.message);
      }
      const prepared = resolveReactionPlan(wiring, catalogue, input);
      if (!prepared.ok) return refuse(prepared.causeCode, prepared.message);
      if (input["--yes"] !== prepared.fingerprint)
        return refuse(
          "DOMAIN_YES_MISMATCH",
          `Nothing was recorded for ${prepared.run.text}: --yes does not match the current Reaction, planned change or private folder. Run meme reaction plan ${prepared.run.text} for a fresh yes.`,
        );
      const { run, artifact, slot, next } = prepared;
      const key = artifact.key;
      const work = keepEnding<ReactionWriteEnding>(causeFrom);
      const outcome = await state.transaction(
        context.state,
        {
          command: writeIdentity,
          scope: {
            resources: [{ resource: "reaction", key: `${key.text}.${slot}` }],
          },
          facts: { run: run.text, artifact: key.text },
          supersedeUnresolved: true,
        },
        (transaction) =>
          work.run(async () => {
            const removal = await runRemoveRefusal(
              catalogue,
              run,
              `Meme Run ${run.text}`,
            );
            if (removal !== null) return { ...removal, kind: "refused" };
            const freshArtifact = findReactionMeme(catalogue, run.text);
            if (!freshArtifact.ok)
              return {
                kind: "refused",
                causeCode: freshArtifact.causeCode,
                message: freshArtifact.message,
              };
            const freshSetting = wiring.privateFolder();
            if (freshSetting.status !== "set") {
              const problem = privateFolderSettingRefusal(freshSetting);
              return {
                kind: "refused",
                causeCode: problem.causeCode,
                message: problem.message,
              };
            }
            const where = join(wiring.stateRoot, "settings.json");
            const block = reactionFolderBlock(freshSetting.path);
            if (block !== null) {
              const problem = folderBlockRefusal(block, where);
              return {
                kind: "refused",
                causeCode: problem.causeCode,
                message: problem.message,
              };
            }
            const freshRead = readReactionSlot({
              privateFolder: freshSetting.path,
              artifact: freshArtifact.artifact.key,
              imageSha256: freshArtifact.artifact.imageSha256,
              slot,
            });
            if (
              freshRead.status === "no-private-folder" ||
              freshRead.status === "folder-missing" ||
              freshRead.status === "not-readable"
            ) {
              const problem = reactionFolderRefusal(freshRead, where);
              return {
                kind: "refused",
                causeCode: problem.causeCode,
                message: problem.message,
              };
            }
            const freshCurrent =
              freshRead.status === "found"
                ? reactionValueOf(freshRead.reaction)
                : null;
            const freshFingerprint = reactionPlanSha256Of({
              privateFolder: freshRead.realPrivateFolder,
              artifact: freshArtifact.artifact.key,
              imageSha256: freshArtifact.artifact.imageSha256,
              current: freshCurrent,
              next,
            });
            if (input["--yes"] !== freshFingerprint)
              return {
                kind: "refused",
                causeCode: "DOMAIN_YES_MISMATCH",
                message: `Nothing was recorded for ${run.text}: the Reaction or private folder changed before this command ran. Run meme reaction plan ${run.text} for a fresh yes.`,
              };
            const record = reactionToRecord(
              freshArtifact.artifact.key,
              freshArtifact.artifact.imageSha256,
              next,
            );
            const expectedJson = JSON.stringify(next);
            await transaction.record(
              "reaction.write",
              () => {
                const written = writeReaction(
                  freshRead.realPrivateFolder,
                  record,
                );
                if (!written.ok) throw new Error(written.reason);
                return Promise.resolve(true);
              },
              () => {
                const back = readReactionSlot({
                  privateFolder: freshRead.realPrivateFolder,
                  artifact: freshArtifact.artifact.key,
                  imageSha256: freshArtifact.artifact.imageSha256,
                  slot,
                });
                return Promise.resolve(
                  back.status === "found" &&
                    JSON.stringify(reactionValueOf(back.reaction)) ===
                      expectedJson,
                );
              },
            );
            return { kind: "saved" };
          }),
      );
      if (outcome.kind !== "ran") {
        const refused = coordinationCause(outcome);
        return refuse(
          refused.causeCode,
          `Nothing was recorded for ${run.text}. ${refused.message}`,
        );
      }
      const { proof } = outcome;
      const ending = work.result();
      const idempotency = { idempotencyKey: `${key.text}:${slot}` };
      if (proof.transactionState === "unchanged") {
        if (ending.kind === "refused")
          return refuse(ending.causeCode, ending.message);
        const reason =
          ending.kind === "threw" ? ending.reason : "the write did not start";
        return refuse(
          "DOMAIN_STEP_FAILED",
          `Nothing was recorded for ${run.text}: ${reason}.`,
        );
      }
      if (proof.transactionState !== "completed") {
        const reason = ending.kind === "threw" ? `: ${ending.reason}` : "";
        return context.result(
          {
            commandIdentity: writeIdentity,
            causeCode: "DOMAIN_CHANGE_UNCONFIRMED",
          },
          {
            message: `Recording Reaction for ${run.text} is not confirmed${reason}.${stateText(outcome, reason)} Run ${rerun}.`,
            data: null,
            transaction: proof,
            ...idempotency,
          },
        );
      }
      return context.result(
        {
          commandIdentity: writeIdentity,
          causeCode: "SUCCESS_COMPLETED" satisfies keyof typeof commonCauses,
        },
        {
          message: `Recorded ${reactionSummaryOf(next)} for ${run.text}.`,
          data: {
            run: run.text,
            artifact: key.text,
            imageSha256: artifact.imageSha256,
            recorded: reactionViewOf(next),
          },
          transaction: proof,
          ...idempotency,
        },
      );
    },
  });
}
