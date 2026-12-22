import { changing, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses, RecordedEffect } from "agent-cli-kernel";
import type { stateAddon } from "agent-cli-kernel/addons/state";
import { requestKeyFor } from "../artifact/rules.ts";
import type { ArtifactKey } from "../artifact/rules.ts";
import type { ArtifactRecord, Catalogue } from "../catalogue/catalogue.ts";
import type { Source } from "../catalogue/source.ts";
import { sourceFromBytes } from "../catalogue/source.ts";
import { keepCopyFor, sha256Of } from "../keep/rules.ts";
import type { ResolvedSettings } from "../settings/rules.ts";
import type { KeepPort, StudioPort } from "../shared/ports.ts";
import type { CompletedJob, JobEnding } from "../studio/rules.ts";
import { artifactKeyArgument } from "./artifact-plan.ts";
import { timeoutFlag } from "./make-flags.ts";
import {
  coordinationCause,
  endingMessage,
  keepFor,
  startStudio,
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
import { recordAndWait } from "./studio-job.ts";
import type { Wiring } from "./wiring.ts";

const identity = "agent-content-studio.artifact-promote";

type PromoteRecorder = {
  record<T>(
    effect: "job.start" | "keep.copy" | "record.final",
    operation: (
      recorded: RecordedEffect<"job.start" | "keep.copy" | "record.final">,
    ) => Promise<T>,
    readBack: (result: T) => Promise<boolean>,
  ): Promise<T>;
};

type PromotePlan = {
  readonly studio: StudioPort;
  readonly keep: KeepPort;
  readonly keepEffect: Parameters<typeof keepFor>[2];
  readonly catalogue: Catalogue;
  readonly wiring: Wiring;
  readonly preview: ArtifactRecord;
  readonly requestKey: string;
  readonly source: Source;
  readonly settings: ResolvedSettings;
  readonly timeoutSeconds: number | undefined;
  readonly signal: AbortSignal;
};

async function keepAndRecord(
  transaction: PromoteRecorder,
  plan: PromotePlan,
  job: CompletedJob,
): Promise<void> {
  const { catalogue, keep, preview } = plan;
  const key: ArtifactKey = preview.key;
  const provenance = {
    ...preview.provenance,
    studio: plan.studio.capabilities.studio,
    settings: plan.settings,
  };
  const copy = keepCopyFor({
    artifact: key.text,
    audio: job.audio,
    sourceText: plan.source.text,
    provenance,
  });
  let kept = false;
  const stored = await transaction.record(
    "keep.copy",
    async (recorded) => {
      plan.keepEffect.current = recorded;
      try {
        return (await keep.find(copy.contentHash)) ?? (await keep.put(copy));
      } finally {
        plan.keepEffect.current = undefined;
      }
    },
    async () => {
      kept = (await keep.find(copy.contentHash)) !== undefined;
      return kept;
    },
  );
  if (!kept) return;
  const record: ArtifactRecord = {
    key,
    stage: "final",
    jobKey: job.key,
    audioSha256: sha256Of(job.audio),
    provenance,
    kept: { name: stored.name, contentHash: stored.contentHash },
  };
  await transaction.record(
    "record.final",
    async () => {
      await catalogue.writeBytes(catalogue.audioPath(key, "final"), job.audio);
      await catalogue.writeArtifact(record);
    },
    () => {
      const back = catalogue.artifact(key);
      return Promise.resolve(
        back.kind === "found" &&
          back.value.stage === "final" &&
          back.value.audioSha256 === record.audioSha256,
      );
    },
  );
}

type PromoteRefusal = {
  readonly causeCode:
    | "DOMAIN_ARTIFACT_NOT_PREVIEW"
    | "DOMAIN_STATE_UNREADABLE"
    | "DOMAIN_JOB_LIMIT_REACHED"
    | "DOMAIN_SOURCE_CHANGED"
    | "DOMAIN_SETTINGS_CHANGED"
    | "DOMAIN_JOB_NOT_LISTED"
    | "DOMAIN_JOB_NOT_RECORDED";
  readonly message: string;
};

async function promote(
  transaction: PromoteRecorder,
  plan: PromotePlan,
): Promise<{ readonly ending?: JobEnding; readonly refusal?: PromoteRefusal }> {
  const again = plan.catalogue.artifact(plan.preview.key);
  if (again.kind !== "found")
    return {
      refusal: {
        causeCode: "DOMAIN_STATE_UNREADABLE",
        message: `The record of ${plan.preview.key.text} cannot be read inside its lock. Repair the record that state report names, then run artifact promote ${plan.preview.key.text} again.`,
      },
    };
  if (again.value.stage === "final")
    return {
      refusal: {
        causeCode: "DOMAIN_ARTIFACT_NOT_PREVIEW",
        message: `${plan.preview.key.text} became final while this command waited for its lock. Publish it with episode publish ${plan.preview.key.text} --feed <name>.`,
      },
    };
  const ending = await recordAndWait(transaction, plan);
  if (ending.kind === "refused") return { ending, refusal: ending };
  if (ending.kind === "completed")
    await keepAndRecord(transaction, plan, ending.job);
  return { ending };
}

function sourceOf(
  catalogue: Catalogue,
  preview: ArtifactRecord,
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

export function artifactPromote(
  state: ReturnType<typeof stateAddon>,
  wiring: Wiring,
  catalogue: Catalogue,
) {
  return changing({
    identity,
    route: ["artifact", "promote"],
    summary:
      "Promote a Preview: a Studio Job makes it again without the draft Profile, then the Keep Port keeps the final Artifact's copy.",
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
      stateUnreadableStation(identity),
      packStation(identity),
      adapterStation(identity),
      keepRefusedStation(identity),
      signInStation(identity),
      sourceChangedStation(identity),
      settingsChangedStation(identity),
      ...jobRecordStations(
        identity,
        "Run the same command again first, because a Studio can list a Job late. If the Job is still not listed, start a new Run: run artifact make without --run, and promote the new Preview.",
      ),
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
      const snapshot = sourceOf(catalogue, preview);
      if (!snapshot.ok) return refuse(snapshot.causeCode, snapshot.message);
      const { source } = snapshot;
      const keepEffect: Parameters<typeof keepFor>[2] = {
        current: undefined,
      };
      const keep = await keepFor(
        wiring.ports.keep,
        context.programs,
        keepEffect,
      );
      if (!keep.ok) return refuse(keep.causeCode, keep.message);
      const requestKey = requestKeyFor(key.text, "final");
      const start = await startStudio(wiring.ports, catalogue, {
        requestKey,
        sourceSha256: source.sha256,
        settings,
      });
      if (!start.ok) return refuse(start.causeCode, start.message);
      let promoted: Awaited<ReturnType<typeof promote>> = {};
      const outcome = await state.transaction(
        context.state,
        {
          command: identity,
          scope: {
            resources: [
              { resource: "artifact", key: key.text },
              { resource: "studio", key: start.studio.capabilities.studio },
            ],
          },
          facts: { artifact: key.text },
          supersedeUnresolved: true,
        },
        async (transaction) => {
          promoted = await promote(transaction, {
            studio: start.studio,
            keep: keep.port,
            keepEffect,
            catalogue,
            wiring,
            preview,
            requestKey,
            source,
            settings,
            timeoutSeconds: input["--timeout"],
            signal: context.signal,
          });
        },
      );
      if (outcome.kind !== "ran")
        return refuse(
          coordinationCause(outcome.kind),
          `Nothing was promoted for ${key.text}: ${outcome.kind}.`,
        );
      const proof = outcome.proof;
      const facts = { idempotencyKey: key.text };
      if (proof.transactionState === "unchanged")
        return promoted.refusal
          ? refuse(promoted.refusal.causeCode, promoted.refusal.message)
          : refuse(
              "DOMAIN_STATE_UNAVAILABLE",
              `Nothing was promoted for ${key.text}.`,
            );
      if (proof.transactionState === "partially-completed") {
        const ended = endingMessage(
          promoted.ending,
          `artifact promote ${key.text}`,
        );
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
            message: `Promoting ${key.text} is not confirmed; run artifact promote ${key.text} again to resume it.`,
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
