import { changing, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import type { stateAddon } from "agent-cli-kernel/addons/state";
import { artifactKinds, requestKeyFor } from "../artifact/rules.ts";
import type { AudioOverviewRecord } from "../catalogue/artifact-record.ts";
import type { ArtifactRecord, Catalogue } from "../catalogue/catalogue.ts";
import type { Source } from "../catalogue/source.ts";
import { sourceFromBytes } from "../catalogue/source.ts";
import { keepCopyFor, sha256Of } from "../keep/rules.ts";
import { keepAndRecord } from "./artifact-final.ts";
import type {
  FinalPlan,
  FinalStep,
  FinalChange,
  KeepPlan,
  PromoteStepEnding,
} from "./artifact-final.ts";
import { artifactKeyArgument } from "./artifact-plan.ts";
import { memeImageFinal } from "./meme-final.ts";
import { promotePlanFlag } from "./meme-flags.ts";
import {
  memeImageFinalStation,
  promoteNotImageStation,
  promotePlanRefusedStation,
} from "./meme-stations.ts";
import { timeoutFlag } from "./make-flags.ts";
import {
  coordinationCause,
  endingMessage,
  keepFor,
  startStudio,
  unchangedRefusal,
} from "./preflight.ts";
import type { CauseRefused } from "./preflight.ts";

import { findPreview } from "./promote-checks.ts";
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
import { jobCoordination, recordAndWait } from "./studio-job.ts";
import type { Wiring } from "./wiring.ts";
import { keepEnding, causeFrom, unknownText } from "./change-ending.ts";

const identity = "agent-content-studio.artifact-promote";

type PromotePlan = KeepPlan & {
  readonly step: FinalStep;
  readonly rerun: string;
};

type AudioPlan = Parameters<typeof recordAndWait>[1] & {
  readonly preview: AudioOverviewRecord;
};

async function makeAgain(
  transaction: FinalChange,
  plan: AudioPlan,
): ReturnType<FinalStep> {
  const ending = await recordAndWait(transaction, plan);
  if (ending.kind === "refused") return { ending, made: null };
  if (ending.kind !== "completed")
    return { ending: { kind: "ended", ending }, made: null };
  const { key: jobKey, audio } = ending.job;
  const parts = {
    kind: plan.preview.kind,
    jobKey,
    audioSha256: sha256Of(audio),
    provenance: {
      ...plan.preview.provenance,
      studio: plan.studio.capabilities.studio,
      settings: plan.settings,
    },
  } as const;
  return {
    ending: { kind: "ended", ending },
    made: {
      bytes: audio,
      path: plan.catalogue.audioPath(plan.preview.key, "final"),
      copy: keepCopyFor({
        kind: parts.kind,
        artifact: plan.preview.key.text,
        bytes: audio,
        sourceText: plan.source.text,
        provenance: parts.provenance,
      }),
      parts,
    },
  };
}

type PromoteEnding =
  | PromoteStepEnding
  | { readonly kind: "image-final"; readonly message: string };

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
  const { ending, made } = await plan.step(transaction, again.value);
  if (made !== null) await keepAndRecord(transaction, plan, made);
  return ending;
}

function sourceOf(
  catalogue: Catalogue,
  preview: AudioOverviewRecord,
):
  | { readonly ok: true; readonly source: Source }
  | CauseRefused<"DOMAIN_STATE_UNREADABLE"> {
  const refused = (message: string) =>
    ({ ok: false, causeCode: "DOMAIN_STATE_UNREADABLE", message }) as const;
  const { key, provenance } = preview;
  const snapshot = catalogue.readBytes(catalogue.sourcePath(key));
  if (snapshot.kind === "unreadable")
    return refused(
      `The Source snapshot of ${key.text} is unreadable: ${snapshot.reason}`,
    );
  if (snapshot.kind === "read") {
    const source = sourceFromBytes(provenance.sourceName, snapshot.bytes);
    if (source.ok && source.value.sha256 === provenance.sourceSha256)
      return { ok: true, source: source.value };
  }
  return refused(
    `The Source snapshot of ${key.text} cannot be read from user state, or its SHA-256 differs from the one recorded with the Preview. Restore the snapshot, or make a new Preview in a new Run with artifact make (leave out --run).`,
  );
}

function audioFinal(
  wiring: Wiring,
  plan: Pick<
    AudioPlan,
    "catalogue" | "preview" | "settings" | "timeoutSeconds" | "signal"
  >,
): FinalPlan {
  const { catalogue, preview, settings } = plan;
  const snapshot = sourceOf(catalogue, preview);
  if (!snapshot.ok) return snapshot;
  const { source } = snapshot;
  const requestKey = requestKeyFor(preview.key.text, "final");
  return {
    ok: true,
    start: async () => {
      const start = await startStudio(wiring.ports, catalogue, {
        requestKey,
        sourceSha256: source.sha256,
        settings,
      });
      if (!start.ok) return start;
      const { studio } = start;
      return {
        ok: true,
        scope: jobCoordination(preview.key, studio),
        step: (transaction) =>
          makeAgain(transaction, {
            ...plan,
            studio,
            wiring,
            requestKey,
            source,
          }),
      };
    },
  };
}

function finalPlan(
  wiring: Wiring,
  plan: Pick<
    AudioPlan,
    "catalogue" | "settings" | "timeoutSeconds" | "signal"
  > & {
    readonly preview: ArtifactRecord;
    readonly yes: string | undefined;
  },
): FinalPlan {
  const { preview, yes } = plan;
  switch (preview.kind) {
    case "audio-overview":
      return yes === undefined
        ? audioFinal(wiring, { ...plan, preview })
        : {
            ok: false,
            causeCode: "DOMAIN_YES_UNEXPECTED",
            message: `Audio promote does not take --yes. Run artifact promote ${preview.key.text} without --yes.`,
          };
    case "meme-image":
      return memeImageFinal(plan.catalogue, preview, yes);
    default: {
      const unhandled: never = preview;
      return unhandled;
    }
  }
}

function pinnedFolderFor(
  catalogue: Catalogue,
  contentHash: string | undefined,
):
  | { readonly ok: true; readonly folder: string | undefined }
  | CauseRefused<"DOMAIN_STATE_UNREADABLE"> {
  if (contentHash === undefined) return { ok: true, folder: undefined };
  const place = catalogue.keepPlace(contentHash);
  if (place.kind === "unreadable")
    return {
      ok: false,
      causeCode: "DOMAIN_STATE_UNREADABLE",
      message: place.reason,
    };
  return {
    ok: true,
    folder: place.kind === "found" ? place.value.folder : undefined,
  };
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
      options: [timeoutFlag, promotePlanFlag],
    },
    capabilities: { programs: true },
    effectClass: "external",
    effects: ["job.start", "keep.copy", "record.final"],
    ifNoResult: state.descriptor.ifNoResult,
    heldLockCause: "DOMAIN_CHANGE_HELD",
    unresolvedCaseCause: "DOMAIN_RUN_UNRESOLVED",
    stations: [
      successStation(
        identity,
        "The Artifact is final and the Keep Port holds its copy.",
      ),
      artifactUnknownStation(identity),
      notPreviewStation(identity),
      memeImageFinalStation(identity),
      promotePlanRefusedStation(identity),
      promoteNotImageStation(identity),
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
      const refuse = (
        causeCode:
          | "DOMAIN_ARTIFACT_UNKNOWN"
          | "DOMAIN_ARTIFACT_NOT_PREVIEW"
          | "DOMAIN_IMAGE_FINAL"
          | "DOMAIN_YES_MISMATCH"
          | "DOMAIN_YES_UNEXPECTED"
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
          { message, data: null, effects: unchangedEffects },
        );
      const checked = findPreview(catalogue, wiring.packs, input.artifact);
      if (!checked.ok) return refuse(checked.causeCode, checked.message);
      const { key, preview, settings } = checked;
      const inputs = finalPlan(wiring, {
        catalogue,
        preview,
        settings,
        yes: input["--yes"],
        timeoutSeconds: input["--timeout"],
        signal: context.signal,
      });
      if (!inputs.ok) return refuse(inputs.causeCode, inputs.message);
      const pinned = pinnedFolderFor(catalogue, inputs.contentHash);
      if (!pinned.ok) return refuse(pinned.causeCode, pinned.message);
      const keepEffect: Parameters<typeof keepFor>[2] = {
        current: undefined,
      };
      const keep = await keepFor(
        wiring.ports.keep,
        context.programs,
        keepEffect,
        { folder: pinned.folder, contentHash: inputs.contentHash },
      );
      if (!keep.ok) return refuse(keep.causeCode, keep.message);
      const start = await inputs.start();
      if (!start.ok) return refuse(start.causeCode, start.message);
      const rerun =
        preview.kind === "meme-image" && input["--yes"] !== undefined
          ? `artifact promote ${key.text} --yes ${input["--yes"]}`
          : `artifact promote ${key.text}`;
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
            }),
          ),
      );
      const nothing = `Nothing was promoted for ${key.text}`;
      if (outcome.kind !== "ran") {
        const refused = coordinationCause(outcome);
        return refuse(refused.causeCode, `${nothing}. ${refused.message}`);
      }
      const proof = outcome.proof;
      const ending = work.result();
      if (ending.kind === "image-final")
        return refuse("DOMAIN_IMAGE_FINAL", ending.message);
      if (ending.kind === "yes-mismatch")
        return refuse("DOMAIN_YES_MISMATCH", ending.message);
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
            message: `${key.text}: ${ended.message}`,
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
            message: `Promoting ${key.text} ${unknownText(outcome, ending, rerun)}`,
            data: null,
            transaction: proof,
            ...facts,
          },
        );
      return context.result(
        {
          commandIdentity: identity,
          causeCode: "SUCCESS_COMPLETED" satisfies keyof typeof commonCauses,
        },
        {
          message: `${key.text} is final, and the Keep Port holds its copy.`,
          data: { artifact: key.text, stage: "final", settings },
          transaction: proof,
          ...facts,
        },
      );
    },
  });
}
