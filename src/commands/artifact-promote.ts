import { changing, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import type { stateAddon } from "agent-cli-kernel/addons/state";
import { artifactKinds } from "../artifact/rules.ts";
import type { ArtifactRecord, Catalogue } from "../catalogue/catalogue.ts";
import { audioFinal } from "./audio-final.ts";
import type { AudioPlan, StudioPrograms } from "./audio-final.ts";
import { keepAndRecord } from "./artifact-final.ts";
import type {
  FinalPlan,
  FinalStep,
  FinalChange,
  KeepPlan,
  PromoteStepEnding,
} from "./artifact-final.ts";
import { artifactKeyArgument, descriptionFlag } from "./artifact-plan.ts";
import { infographicImageFinal } from "./infographic-final.ts";
import { finishedInfographic, promoteWords } from "./infographic-promote.ts";
import {
  infographicDescriptionStation,
  infographicFinalStation,
} from "./infographic-stations.ts";
import { memeImageFinal } from "./meme-final.ts";
import { keptAddressFor } from "./keep-address.ts";
import { endPromoteChange } from "./end-change.ts";
import {
  promoteConstraints,
  promoteEndingFlag,
  promotePlanFlag,
} from "./meme-flags.ts";
import { artifactRemoveRefusal } from "./meme-remove-text.ts";
import {
  endChangeStation,
  memeImageFinalStation,
  promoteNotImageStation,
  promotePlanRefusedStation,
  runRecordStation,
} from "./meme-stations.ts";
import { timeoutFlag } from "./make-flags.ts";
import {
  coordinationCause,
  endingMessage,
  keepFor,
  unchangedRefusal,
} from "./preflight.ts";
import type { CauseRefused } from "./preflight.ts";

import { findPreview, pinnedFolderFor } from "./promote-checks.ts";
import type { FoundPreview } from "./promote-checks.ts";
import { jobRecordStations } from "./job-record-stations.ts";
import {
  adapterStation,
  artifactUnknownStation,
  notPreviewStation,
  packStation,
  signInStation,
  keepRefusedStation,
  settingsChangedStation,
  sourceChangedStation,
  stateUnreadableStation,
  studioJobStations,
  successStation,
} from "./stations.ts";
import {
  lockedNotes,
  promoteLocksFor,
  packsAndArchetypesOf,
} from "./promote-locks.ts";
import type { Wiring } from "./wiring.ts";
import { keepEnding, causeFrom, unknownText } from "./change-ending.ts";
import type { ChangeEnding, NotRun } from "./change-ending.ts";

const identity = "agent-content-studio.artifact-promote";
const promoteEffects = [
  "job.start",
  "keep.copy",
  "pack.lock",
  "record.final",
] as const;

type PromotePlan = KeepPlan & {
  readonly step: FinalStep;
  readonly rerun: string;
};

type PromoteEnding =
  | PromoteStepEnding
  | { readonly kind: "image-final"; readonly message: string }
  | {
      readonly kind: "being-removed";
      readonly causeCode: "DOMAIN_RUN_USED" | "DOMAIN_STATE_UNREADABLE";
      readonly message: string;
    };

function lateEndingOf(
  ending: PromoteEnding | NotRun,
):
  | { readonly ok: true; readonly ending: ChangeEnding }
  | CauseRefused<
      | "DOMAIN_IMAGE_FINAL"
      | "DOMAIN_YES_MISMATCH"
      | "DOMAIN_RUN_USED"
      | "DOMAIN_STATE_UNREADABLE"
    > {
  switch (ending.kind) {
    case "image-final":
      return {
        ok: false,
        causeCode: "DOMAIN_IMAGE_FINAL",
        message: ending.message,
      };
    case "yes-mismatch":
      return {
        ok: false,
        causeCode: "DOMAIN_YES_MISMATCH",
        message: ending.message,
      };
    case "being-removed":
      return {
        ok: false,
        causeCode: ending.causeCode,
        message: ending.message,
      };
    case "refused":
    case "threw":
    case "not-run":
    case "ended":
      return { ok: true, ending };
    default: {
      const unhandled: never = ending;
      return unhandled;
    }
  }
}

async function promote(
  transaction: FinalChange,
  plan: PromotePlan,
): Promise<PromoteEnding> {
  const again = plan.catalogue.artifact(plan.preview.key);
  if (again.kind !== "found")
    return {
      kind: "refused",
      causeCode: "DOMAIN_STATE_UNREADABLE",
      message: `The record of ${plan.preview.key.text} cannot be read inside its lock. Repair the record that state report names, then run ${plan.rerun} again.`,
    };
  const { becomesFinal } = artifactKinds[plan.preview.kind];
  const waited = `${plan.preview.key.text} became final while this command waited for its lock.`;
  if (again.value.stage === "final" && becomesFinal === "as-it-is")
    return { kind: "image-final", message: waited };
  if (again.value.stage === "final")
    return {
      kind: "refused",
      causeCode: "DOMAIN_ARTIFACT_NOT_PREVIEW",
      message: `${waited} Publish it with episode publish ${plan.preview.key.text} --feed <name>.`,
    };
  const removal = await artifactRemoveRefusal(plan.catalogue, again.value);
  if (removal !== null) return { ...removal, kind: "being-removed" };
  if (plan.locks.change === null)
    await transaction.notNeeded({
      effect: "pack.lock",
      reason: "No private Pack or Archetype was used.",
    });
  const { ending, made } = await plan.step(transaction, again.value);
  if (made !== null) await keepAndRecord(transaction, plan, made);
  return ending;
}

function finalPlan(
  wiring: Wiring,
  found: FoundPreview,
  plan: Pick<AudioPlan, "catalogue" | "timeoutSeconds" | "signal"> &
    StudioPrograms & {
      readonly yes: string | undefined;
      readonly description: string | undefined;
    },
): FinalPlan {
  const { yes, description, catalogue } = plan;
  if (found.kind === "infographic")
    return infographicImageFinal(catalogue, found.preview, {
      yes,
      description,
    });
  const { preview, settings } = found;
  switch (preview.kind) {
    case "audio-overview":
      return yes === undefined
        ? audioFinal(wiring, { ...plan, preview, settings })
        : {
            ok: false,
            causeCode: "DOMAIN_YES_UNEXPECTED",
            message: `Audio promote does not take --yes. Run artifact promote ${preview.key.text} without --yes.`,
          };
    case "meme-image":
      return memeImageFinal(catalogue, preview, yes);
    default: {
      const unhandled: never = preview;
      return unhandled;
    }
  }
}

function rerunFor(preview: ArtifactRecord, yes: string | undefined): string {
  if (preview.kind === "infographic")
    return "the same artifact promote command, with the same yes and written description";
  const command = `artifact promote ${preview.key.text}`;
  return artifactKinds[preview.kind].becomesFinal === "as-it-is" &&
    yes !== undefined
    ? `${command} --yes ${yes}`
    : command;
}

function lockedPlace(
  wiring: Wiring,
  catalogue: Catalogue,
  preview: ArtifactRecord,
  contentHash: string | undefined,
) {
  const locks = promoteLocksFor(wiring, packsAndArchetypesOf(preview));
  if (!locks.ok) return locks;
  const pinned = pinnedFolderFor(catalogue, contentHash);
  return pinned.ok
    ? ({ ok: true, folder: pinned.folder, locks: locks.value } as const)
    : pinned;
}

export function artifactPromote(
  state: ReturnType<typeof stateAddon>,
  wiring: Wiring,
  catalogue: Catalogue,
) {
  return changing({
    identity,
    route: ["artifact", "promote"],
    summary:
      "Promote a Preview: a Studio Job makes audio again without the draft Profile, and a picture becomes final exactly as it is; then the Keep Port keeps the final Artifact's copy.",
    input: {
      ...emptyInput,
      arguments: [artifactKeyArgument],
      options: [
        timeoutFlag,
        promotePlanFlag,
        descriptionFlag,
        promoteEndingFlag,
      ],
      constraints: promoteConstraints,
    },
    capabilities: { programs: true },
    effectClass: "external",
    effects: promoteEffects,
    ifNoResult: state.descriptor.ifNoResult,
    heldLockCause: "DOMAIN_CHANGE_HELD",
    unresolvedCaseCause: "DOMAIN_RUN_UNRESOLVED",
    stations: [
      successStation(
        identity,
        "The Artifact is final and the Keep Port holds its copy.",
      ),
      endChangeStation(identity),
      artifactUnknownStation(identity),
      notPreviewStation(identity),
      memeImageFinalStation(identity),
      runRecordStation(identity),
      promotePlanRefusedStation(identity),
      promoteNotImageStation(identity),
      infographicDescriptionStation(identity),
      infographicFinalStation(identity),
      stateUnreadableStation(identity),
      packStation(identity),
      adapterStation(identity),
      keepRefusedStation(identity),
      signInStation(identity),
      sourceChangedStation(identity),
      settingsChangedStation(identity),
      ...jobRecordStations(identity, {
        notListed:
          "Run the same command again first, because a Studio can list a Job late. If the Job is still not listed, start a new Run: run artifact make without --run, and promote the new Preview.",
        notRecorded:
          "Start a new Run: run artifact make without --run, and promote the new Preview.",
      }),
      ...studioJobStations(identity, {
        rerun: "the same artifact promote command",
        failedRepair:
          "The Preview stays as it is. Run state report to see the failed Job, then make a new Preview in a new Run with artifact make (leave out --run) and promote that one.",
      }),
    ],
    run: async (input, context) => {
      const words = promoteWords(catalogue, input.artifact);
      const refuse = (
        causeCode:
          | "DOMAIN_ARTIFACT_UNKNOWN"
          | "DOMAIN_ARTIFACT_NOT_PREVIEW"
          | "DOMAIN_IMAGE_FINAL"
          | "DOMAIN_INFOGRAPHIC_FINAL"
          | "DOMAIN_RUN_USED"
          | "DOMAIN_YES_MISMATCH"
          | "DOMAIN_YES_UNEXPECTED"
          | "DOMAIN_DESCRIPTION_REFUSED"
          | "DOMAIN_STATE_UNREADABLE"
          | "DOMAIN_PACK_UNREADABLE"
          | "DOMAIN_ADAPTER_MISSING"
          | "DOMAIN_KEEP_REFUSED"
          | "DOMAIN_SIGN_IN_NEEDED"
          | "DOMAIN_SOURCE_CHANGED"
          | "DOMAIN_SETTINGS_CHANGED"
          | "DOMAIN_JOB_NOT_LISTED"
          | "DOMAIN_JOB_NOT_RECORDED"
          | "DOMAIN_JOB_LIMIT_REACHED"
          | "DOMAIN_STEP_FAILED"
          | "DOMAIN_CHANGE_HELD"
          | "DOMAIN_RUN_UNRESOLVED"
          | "DOMAIN_STATE_UNAVAILABLE",
        message: string,
      ) =>
        context.result(
          { commandIdentity: identity, causeCode },
          {
            message: words.refused(message),
            data: null,
            effects: unchangedEffects,
          },
        );
      if (input["--give-up"] === true) {
        const ended = await endPromoteChange(
          {
            state,
            capability: context.state,
            command: identity,
            effects: promoteEffects,
          },
          catalogue,
          input.artifact,
        );
        return ended.ok
          ? context.result(
              {
                commandIdentity: identity,
                causeCode:
                  "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
              },
              ended.facts,
            )
          : refuse(ended.causeCode, ended.message);
      }
      const finished = await finishedInfographic(
        catalogue,
        wiring.ports.keep,
        context.programs,
        input.artifact,
      );
      if (finished !== null)
        return context.result(
          { commandIdentity: identity, causeCode: "DOMAIN_INFOGRAPHIC_FINAL" },
          finished,
        );
      const checked = findPreview(
        catalogue,
        wiring.packs,
        input.artifact,
        input["--description"],
      );
      if (!checked.ok) return refuse(checked.causeCode, checked.message);
      const { key, preview, settings } = checked;
      const removal = await artifactRemoveRefusal(catalogue, preview);
      if (removal !== null) return refuse(removal.causeCode, removal.message);
      const inputs = finalPlan(wiring, checked, {
        catalogue,
        yes: input["--yes"],
        description: input["--description"],
        timeoutSeconds: input["--timeout"],
        signal: context.signal,
        inspect: context.programs.inspect,
      });
      if (!inputs.ok) return refuse(inputs.causeCode, inputs.message);
      const place = lockedPlace(wiring, catalogue, preview, inputs.contentHash);
      if (!place.ok) return refuse(place.causeCode, place.message);
      const keepEffect: KeepPlan["keepEffect"] = {
        current: undefined,
      };
      const keep = await keepFor(
        wiring.ports.keep,
        context.programs,
        keepEffect,
        {
          folder: place.folder,
          contentHash: inputs.contentHash,
          copy: inputs.copy,
        },
      );
      if (!keep.ok) return refuse(keep.causeCode, keep.message);
      const start = await inputs.start();
      if (!start.ok) return refuse(start.causeCode, start.message);
      const rerun = rerunFor(preview, input["--yes"]);
      const work = keepEnding<PromoteEnding>(causeFrom);
      const outcome = await state.transaction(
        context.state,
        {
          command: identity,
          scope: start.scope,
          facts: { artifact: key.text },
          supersedeUnresolved: true,
        },
        (transaction) =>
          work.run(() =>
            promote(transaction, {
              keep: keep.port,
              keepEffect,
              catalogue,
              preview,
              step: start.step,
              rerun,
              locks: place.locks,
            }),
          ),
      );
      const nothing = `Nothing was promoted for ${key.text}`;
      if (outcome.kind !== "ran") {
        const refused = coordinationCause(outcome);
        return refuse(refused.causeCode, `${nothing}. ${refused.message}`);
      }
      const proof = outcome.proof;
      const settled = lateEndingOf(work.result());
      if (!settled.ok) return refuse(settled.causeCode, settled.message);
      const { ending } = settled;
      const facts = { idempotencyKey: key.text };
      if (proof.transactionState === "unchanged") {
        const refused = unchangedRefusal(ending, nothing);
        return refuse(refused.causeCode, refused.message);
      }
      if (proof.transactionState === "partially-completed") {
        const ended = endingMessage(outcome, ending, rerun);
        return context.result(
          { commandIdentity: identity, causeCode: ended.causeCode },
          {
            message: words.unfinished(`${key.text}: ${ended.message}`),
            data: null,
            transaction: proof,
            ...facts,
          },
        );
      }
      if (proof.transactionState === "unknown")
        return context.result(
          { commandIdentity: identity, causeCode: "DOMAIN_CHANGE_UNCONFIRMED" },
          {
            message: words.unfinished(
              `Promoting ${key.text} ${unknownText(outcome, ending, rerun)}`,
            ),
            data: null,
            transaction: proof,
            ...facts,
          },
        );
      const saved = await keptAddressFor(catalogue, keep.port, key);
      return context.result(
        {
          commandIdentity: identity,
          causeCode: "SUCCESS_COMPLETED" satisfies keyof typeof commonCauses,
        },
        {
          message: words.kept(
            `${key.text} is final, and the Keep Port holds its copy.${lockedNotes(wiring, packsAndArchetypesOf(preview))}`,
            saved,
          ),
          data: {
            artifact: key.text,
            stage: "final",
            settings,
            link: saved.link,
          },
          transaction: proof,
          ...facts,
        },
      );
    },
  });
}
