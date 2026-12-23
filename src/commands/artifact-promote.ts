import { changing, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import type { stateAddon } from "agent-cli-kernel/addons/state";
import { artifactKinds, requestKeyFor } from "../artifact/rules.ts";
import { contentSha256Of } from "../catalogue/artifact-record.ts";
import type { AudioOverviewRecord } from "../catalogue/artifact-record.ts";
import type { ArtifactRecord, Catalogue } from "../catalogue/catalogue.ts";
import type { Source } from "../catalogue/source.ts";
import { sourceFromBytes } from "../catalogue/source.ts";
import { keepCopyFor, sha256Of } from "../keep/rules.ts";
import type { KeepPort } from "../shared/ports.ts";
import type {
  FinalBytes,
  FinalPlan,
  FinalStep,
  FinalChange,
} from "./artifact-final.ts";
import { artifactKeyArgument } from "./artifact-plan.ts";
import { conceptFinal } from "./concept-final.ts";
import { conceptFinalStation } from "./concept-stations.ts";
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
import {
  completedFrom,
  keepEnding,
  causeFrom,
  unknownText,
} from "./change-ending.ts";
import type { ChangeEnding } from "./change-ending.ts";

const identity = "agent-content-studio.artifact-promote";

type PromotePlan = {
  readonly keep: KeepPort;
  readonly keepEffect: Parameters<typeof keepFor>[2];
  readonly catalogue: Catalogue;
  readonly preview: ArtifactRecord;
  readonly step: FinalStep;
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
  return {
    ending: { kind: "ended", ending },
    made: {
      bytes: audio,
      path: plan.catalogue.audioPath(plan.preview.key, "final"),
      madeFrom: plan.source.text,
      parts: {
        kind: plan.preview.kind,
        jobKey,
        audioSha256: sha256Of(audio),
        provenance: {
          ...plan.preview.provenance,
          studio: plan.studio.capabilities.studio,
          settings: plan.settings,
        },
      },
    },
  };
}

type PromoteEnding =
  | ChangeEnding
  | { readonly kind: "picture-final"; readonly message: string };

async function keepAndRecord(
  transaction: FinalChange,
  plan: PromotePlan,
  { bytes, path, madeFrom, parts }: FinalBytes,
): Promise<void> {
  const { catalogue, keep } = plan;
  const { key } = plan.preview;
  const copy = keepCopyFor({
    kind: parts.kind,
    artifact: key.text,
    bytes,
    sourceText: madeFrom,
    provenance: parts.provenance,
  });
  const kept = await completedFrom<Awaited<ReturnType<KeepPort["put"]>>>(
    (readBack) =>
      transaction.record(
        "keep.copy",
        async (recorded) => {
          plan.keepEffect.current = recorded;
          try {
            return (
              (await keep.find(copy.contentHash)) ?? (await keep.put(copy))
            );
          } finally {
            plan.keepEffect.current = undefined;
          }
        },
        readBack,
      ),
    async () => (await keep.find(copy.contentHash)) !== undefined,
  );
  if (kept.kind === "unconfirmed") return;
  const stored = kept.value;
  const record: ArtifactRecord = {
    key,
    stage: "final",
    ...parts,
    kept: { name: stored.name, contentHash: stored.contentHash },
  };
  const sha256 = contentSha256Of(record);
  await transaction.record(
    "record.final",
    async () => {
      await catalogue.writeBytes(path, bytes);
      await catalogue.writeArtifact(record);
    },
    () => {
      const back = catalogue.artifact(key);
      return Promise.resolve(
        back.kind === "found" &&
          back.value.stage === "final" &&
          contentSha256Of(back.value) === sha256,
      );
    },
  );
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
      message: `The record of ${plan.preview.key.text} cannot be read inside its lock. Repair the record that state report names, then run artifact promote ${plan.preview.key.text} again.`,
    };
  const { becomesFinal } = artifactKinds[plan.preview.kind];
  const waited = `${plan.preview.key.text} became final while this command waited for its lock.`;
  if (again.value.stage === "final" && becomesFinal === "as-it-is")
    return { kind: "picture-final", message: waited };
  if (again.value.stage === "final")
    return {
      kind: "refused",
      causeCode: "DOMAIN_ARTIFACT_NOT_PREVIEW",
      message: `${waited} Publish it with episode publish ${plan.preview.key.text} --feed <name>.`,
    };
  const { ending, made } = await plan.step(transaction);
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
  > & { readonly preview: ArtifactRecord },
): FinalPlan {
  const { preview } = plan;
  switch (preview.kind) {
    case "audio-overview":
      return audioFinal(wiring, { ...plan, preview });
    case "meme-image":
      return conceptFinal(plan.catalogue, preview);
    default: {
      const unhandled: never = preview;
      return unhandled;
    }
  }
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
      options: [timeoutFlag],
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
      conceptFinalStation(identity),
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
        rerun: "artifact promote <artifact>",
        failedRepair:
          "The Preview stays as it is. Run state report to see the failed Job, then make a new Preview in a new Run with artifact make (leave out --run) and promote that one.",
      }),
    ],
    run: async (input, context) => {
      const refuse = (
        causeCode:
          | "DOMAIN_ARTIFACT_UNKNOWN"
          | "DOMAIN_ARTIFACT_NOT_PREVIEW"
          | "DOMAIN_PICTURE_FINAL"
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
        timeoutSeconds: input["--timeout"],
        signal: context.signal,
      });
      if (!inputs.ok) return refuse(inputs.causeCode, inputs.message);
      const keepEffect: Parameters<typeof keepFor>[2] = {
        current: undefined,
      };
      const keep = await keepFor(
        wiring.ports.keep,
        context.programs,
        keepEffect,
      );
      if (!keep.ok) return refuse(keep.causeCode, keep.message);
      const start = await inputs.start();
      if (!start.ok) return refuse(start.causeCode, start.message);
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
            }),
          ),
      );
      const nothing = `Nothing was promoted for ${key.text}`;
      if (outcome.kind !== "ran") {
        const refused = coordinationCause(outcome);
        return refuse(refused.causeCode, `${nothing}. ${refused.message}`);
      }
      const rerun = `artifact promote ${key.text}`;
      const proof = outcome.proof;
      const ending = work.result();
      if (ending.kind === "picture-final")
        return refuse("DOMAIN_PICTURE_FINAL", ending.message);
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
