import { command, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import type { Catalogue } from "../catalogue/catalogue.ts";
import { runArgument } from "./meme-flags.ts";
import { keepHashForRemove } from "./meme-remove-copies.ts";
import { inspectRemoveRuns, type RemoveTryPlan } from "./meme-remove-runs.ts";
import { otherPlacesList } from "./meme-remove-text.ts";
import {
  memeRunStation,
  runRecordStation,
  runUnknownStation,
} from "./meme-stations.ts";
import { stateUnreadableStation, unchangedStation } from "./stations.ts";
import type { Wiring } from "./wiring.ts";

const planIdentity = "agent-content-studio.meme-remove-plan";

export const oneTryFlag = {
  name: "--only-this-try",
  aliases: [],
  summary: "Remove only this one try instead of every try of the meme.",
  required: false,
  repeatable: false,
  value: null,
} as const;

function tryPlanView(entry: RemoveTryPlan) {
  if (entry.kind === "left") {
    return {
      run: entry.run.text,
      number: entry.number,
      alreadyRemoved: true,
      driveCopy: null,
      reactions: [],
      imageStudio: null,
      userState: [],
      artifactRecord: null,
      runRecord: entry.runPath,
      leftBehind: [
        entry.runPath,
        ...(entry.handedInPath === null ? [] : [entry.handedInPath]),
      ],
    };
  }
  const studioPlace =
    entry.record.imageStudio.kind === "hand-in"
      ? {
          kind: "hand-in" as const,
          action: "leave" as const,
          path: entry.handedInPath,
        }
      : {
          kind: "studio" as const,
          studio: entry.record.imageStudio.studio,
          action: "remove" as const,
        };
  const leftBehind = [
    entry.runPath,
    ...(entry.handedInPath === null ? [] : [entry.handedInPath]),
  ];
  return {
    run: entry.run.text,
    number: entry.number,
    alreadyRemoved: false,
    driveCopy:
      entry.driveCopy === null
        ? null
        : {
            contentHash: entry.driveCopy.contentHash,
            place: entry.driveCopy.place ?? null,
            keepFolder: entry.driveCopy.keepFolder ?? null,
            finished: entry.driveCopy.finished,
            sharedWith: entry.driveCopy.sharedWith,
            action:
              entry.driveCopy.sharedWith === null
                ? ("bin" as const)
                : ("leave" as const),
          },
    reactions: entry.reactionPaths,
    imageStudio: studioPlace,
    userState: entry.stateFilePaths,
    artifactRecord: entry.artifactPath,
    runRecord: entry.runPath,
    leftBehind,
  };
}

export function memeRemovePlan(wiring: Wiring, catalogue: Catalogue) {
  return command({
    identity: planIdentity,
    route: ["meme", "remove", "plan"],
    summary:
      "Show the Plan for removing a meme or one try: every copy that would go, place by place and try by try, what stays, what cannot be reached, and the fingerprint that says yes. Changes nothing.",
    input: {
      ...emptyInput,
      arguments: [runArgument],
      options: [oneTryFlag],
    },
    capabilities: {},
    stations: [
      unchangedStation(planIdentity, "The meme removal Plan was made."),
      memeRunStation(planIdentity),
      runUnknownStation(planIdentity),
      runRecordStation(planIdentity),
      stateUnreadableStation(planIdentity),
    ],
    run: async (input, context) => {
      const onlyThisTry = input["--only-this-try"] === true;
      const inspected = await inspectRemoveRuns(
        wiring,
        catalogue,
        input.run,
        onlyThisTry,
      );
      if (!inspected.ok)
        return context.result(
          { commandIdentity: planIdentity, causeCode: inspected.causeCode },
          { message: inspected.message, data: null, effects: unchangedEffects },
        );
      const { plan } = inspected;
      const cannotReach = otherPlacesList(plan.tries);
      const tryViews = plan.tries.map(tryPlanView);
      const scopeLabel = plan.onlyThisTry
        ? `try ${plan.target.text}`
        : `meme ${plan.meme.text} (${String(plan.tries.length)} ${plan.tries.length === 1 ? "try" : "tries"})`;
      const warningText =
        plan.warnings.length === 0 ? "" : ` ${plan.warnings.join(" ")}`;
      const driveCopies = plan.tries.filter(
        (entry) =>
          entry.kind === "active" &&
          keepHashForRemove(entry.driveCopy) !== null,
      );
      const driveNote =
        driveCopies.length > 0
          ? " Drive copies move to Drive's bin (Drive deletes the bin for good after 30 days)."
          : "";
      const message = plan.alreadyComplete
        ? `Plan: ${scopeLabel} is already removed; nothing would change. Cannot reach: ${cannotReach.join(", ")}.`
        : `Plan: remove ${scopeLabel}.${driveNote} Mac copies in user state, Reactions and the drawing Studio folder would be removed; shrunk Run records and any handed-in pictures stay.${warningText} Cannot reach: ${cannotReach.join(", ")}. Run the yesCommand to carry it out; nothing changed.`;
      return context.result(
        {
          commandIdentity: planIdentity,
          causeCode: "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
        },
        {
          message,
          data: {
            target: plan.target.text,
            meme: plan.meme.text,
            onlyThisTry: plan.onlyThisTry,
            alreadyRemoved: plan.alreadyComplete,
            inProgress: plan.activeMark !== null,
            tries: tryViews,
            cannotReach,
            warnings: plan.warnings,
            fingerprint: plan.fingerprint,
            yesCommand: plan.yesCommand,
          },
          effects: unchangedEffects,
        },
      );
    },
  });
}
