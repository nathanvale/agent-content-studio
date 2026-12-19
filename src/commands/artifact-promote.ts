import { changing, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import type { stateAddon } from "agent-cli-kernel/addons/state";
import { requestKeyFor } from "../artifact/rules.ts";
import type { KeepPort } from "../shared/ports.ts";
import { artifactKeyArgument } from "./artifact-plan.ts";
import type { ArtifactRecord, Catalogue } from "./catalogue.ts";
import { keepBagFor } from "./keep-bag.ts";
import { timeoutFlag } from "./make-flags.ts";
import {
  adapterFor,
  coordinationCause,
  endingMessage,
  startStudio,
} from "./preflight.ts";
import { findPreview } from "./promote-checks.ts";
import { sha256Of, sourceFromBytes } from "./source.ts";
import {
  artifactUnknownStation,
  coordinationStations,
  adapterStation,
  jobFailedStation,
  jobLimitStation,
  notPreviewStation,
  packStation,
  pendingStation,
  signInStation,
  stateUnreadableStation,
  successStation,
} from "./stations.ts";
import { recordAndWait } from "./studio-job.ts";
import type { CompletedJob, JobEnding } from "./studio-job.ts";
import type { Wiring } from "./wiring.ts";

const identity = "agent-content-studio.artifact-promote";

type KeepRecorder = {
  record<T>(
    effect: "keep.bag" | "record.final",
    operation: () => Promise<T>,
    readBack: (result: T) => Promise<boolean>,
  ): Promise<T>;
};

async function keepAndRecord(
  transaction: KeepRecorder,
  found: {
    readonly catalogue: Catalogue;
    readonly keep: KeepPort;
    readonly preview: ArtifactRecord;
    readonly sourceText: string;
    readonly job: CompletedJob;
    readonly provenance: ArtifactRecord["provenance"];
  },
): Promise<void> {
  const { catalogue, keep, preview, job } = found;
  const pack = keepBagFor({
    id: preview.id,
    audio: job.audio,
    sourceText: found.sourceText,
    provenance: found.provenance,
  });
  let kept = false;
  const stored = await transaction.record(
    "keep.bag",
    async () => (await keep.find(pack.contentHash)) ?? (await keep.put(pack)),
    async () => {
      kept = (await keep.find(pack.contentHash)) !== undefined;
      return kept;
    },
  );
  if (!kept) return;
  const record: ArtifactRecord = {
    id: preview.id,
    stage: "final",
    jobId: job.id,
    audioSha256: sha256Of(job.audio),
    provenance: found.provenance,
    kept: { name: stored.name, contentHash: stored.contentHash },
  };
  await transaction.record(
    "record.final",
    async () => {
      await catalogue.writeBytes(
        catalogue.audioPath(preview.id, "final"),
        job.audio,
      );
      await catalogue.writeArtifact(record);
    },
    () => {
      const back = catalogue.artifact(preview.id);
      return Promise.resolve(
        back.kind === "found" &&
          back.value.stage === "final" &&
          back.value.audioSha256 === record.audioSha256,
      );
    },
  );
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
      "Promote a Preview: a Studio Job makes it again without the draft Profile, then the Keep Port keeps the final Artifact's package.",
    input: {
      ...emptyInput,
      arguments: [artifactKeyArgument],
      options: [timeoutFlag],
    },
    capabilities: {},
    effectClass: "external",
    effects: ["job.start", "keep.bag", "record.final"],
    ifNoResult: state.descriptor.ifNoResult,
    heldLockCause: "DOMAIN_RUN_HELD",
    unresolvedCaseCause: "DOMAIN_RUN_UNRESOLVED",
    stations: [
      successStation(
        identity,
        "The Artifact is final and the Keep Port holds its package.",
      ),
      artifactUnknownStation(identity),
      notPreviewStation(identity),
      stateUnreadableStation(identity),
      packStation(identity),
      adapterStation(identity),
      signInStation(identity),
      jobLimitStation(identity),
      pendingStation(identity),
      jobFailedStation(identity),
      ...coordinationStations(identity),
    ],
    run: async (input, context) => {
      const refuse = (
        causeCode:
          | "DOMAIN_ARTIFACT_UNKNOWN"
          | "DOMAIN_ARTIFACT_NOT_PREVIEW"
          | "DOMAIN_STATE_UNREADABLE"
          | "DOMAIN_PACK_UNREADABLE"
          | "DOMAIN_ADAPTER_MISSING"
          | "DOMAIN_SIGN_IN_NEEDED"
          | "DOMAIN_JOB_LIMIT_REACHED"
          | "DOMAIN_RUN_HELD"
          | "DOMAIN_RUN_UNRESOLVED"
          | "DOMAIN_STATE_UNAVAILABLE",
        message: string,
      ) =>
        context.result(
          { commandIdentity: identity, causeCode },
          { message, data: null, effects: unchangedEffects },
        );
      const checked = findPreview(catalogue, wiring.packs, input.id);
      if (!checked.ok) return refuse(checked.causeCode, checked.message);
      const { id, preview, settings } = checked;
      const snapshot = catalogue.readBytes(catalogue.sourcePath(id));
      const source =
        snapshot.kind === "read"
          ? sourceFromBytes(preview.provenance.sourceName, snapshot.bytes)
          : undefined;
      if (!source?.ok)
        return refuse(
          "DOMAIN_STATE_UNREADABLE",
          `The Source snapshot of ${id.text} cannot be read from user state.`,
        );
      const keep = adapterFor(wiring.ports.keep, "Keep");
      if (!keep.ok) return refuse(keep.causeCode, keep.message);
      const requestKey = requestKeyFor(id.text, "final");
      const start = await startStudio(wiring.ports, requestKey);
      if (!start.ok) return refuse(start.causeCode, start.message);
      const provenance = {
        ...preview.provenance,
        studio: start.studio.capabilities.studio,
        settings,
      };
      let ending: JobEnding | undefined;
      const outcome = await state.transaction(
        context.state,
        {
          command: identity,
          scope: {
            resources: [{ resource: "artifact", key: id.text }],
          },
          facts: { artifact: id.text },
          supersedeUnresolved: true,
        },
        async (transaction) => {
          ending = await recordAndWait(transaction, {
            start,
            catalogue,
            wiring,
            requestKey,
            source: source.value,
            settings,
            timeoutSeconds: input["--timeout"],
            signal: context.signal,
          });
          if (ending.kind !== "completed") return;
          await keepAndRecord(transaction, {
            catalogue,
            keep: keep.port,
            preview,
            sourceText: source.value.text,
            job: ending.job,
            provenance,
          });
        },
      );
      if (outcome.kind !== "ran")
        return refuse(
          coordinationCause(outcome.kind),
          `Nothing was promoted for ${id.text}: ${outcome.kind}.`,
        );
      const proof = outcome.proof;
      if (proof.transactionState === "unchanged")
        return refuse(
          "DOMAIN_STATE_UNAVAILABLE",
          `Nothing was promoted for ${id.text}.`,
        );
      if (proof.transactionState === "partially-completed") {
        const ended = endingMessage(ending);
        return context.result(
          { commandIdentity: identity, causeCode: ended.causeCode },
          {
            message: `${id.text}: ${ended.message}`,
            data: null,
            transaction: proof,
            idempotencyKey: id.text,
          },
        );
      }
      if (proof.transactionState === "unknown")
        return context.result(
          { commandIdentity: identity, causeCode: "DOMAIN_CHANGE_UNCONFIRMED" },
          {
            message: `Promoting ${id.text} is not confirmed; run artifact promote ${id.text} again to resume it.`,
            data: null,
            transaction: proof,
            idempotencyKey: id.text,
          },
        );
      return context.result(
        {
          commandIdentity: identity,
          causeCode: "SUCCESS_COMPLETED" satisfies keyof typeof commonCauses,
        },
        {
          message: `${id.text} is final, and the Keep Port holds its package.`,
          data: {
            artifact: id.text,
            stage: "final",
            settings,
          },
          transaction: proof,
          idempotencyKey: id.text,
        },
      );
    },
  });
}
