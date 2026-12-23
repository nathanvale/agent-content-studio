import { changing, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses, RecordedEffect } from "agent-cli-kernel";
import type { stateAddon } from "agent-cli-kernel/addons/state";
import { artifactKinds, requestKeyFor } from "../artifact/rules.ts";
import type { KindEntry } from "../artifact/rules.ts";
import type { ArtifactRecord, Catalogue } from "../catalogue/catalogue.ts";
import type { Source } from "../catalogue/source.ts";
import { sourceFromBytes } from "../catalogue/source.ts";
import { keepCopyFor, sha256Of } from "../keep/rules.ts";
import type { ResolvedSettings } from "../settings/rules.ts";
import type { KeepPort, StudioPort } from "../shared/ports.ts";
import { artifactKeyArgument } from "./artifact-plan.ts";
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

type FinalBytes = {
  readonly bytes: Uint8Array;
  readonly path: string;
  readonly parts: Omit<ArtifactRecord, "key" | "stage" | "kept">;
};

type FinalStep = (
  transaction: PromoteRecorder,
  plan: PromotePlan,
) => Promise<{
  readonly ending: ChangeEnding;
  readonly made: FinalBytes | null;
}>;

const makeAgain: FinalStep = async (transaction, plan) => {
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
};

const finalSteps = {
  "made-again": makeAgain,
} satisfies Record<KindEntry["becomesFinal"], FinalStep>;

async function keepAndRecord(
  transaction: PromoteRecorder,
  plan: PromotePlan,
  { bytes, path, parts }: FinalBytes,
): Promise<void> {
  const { catalogue, keep } = plan;
  const { key } = plan.preview;
  const copy = keepCopyFor({
    kind: parts.kind,
    artifact: key.text,
    bytes,
    sourceText: plan.source.text,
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
          back.value.audioSha256 === record.audioSha256,
      );
    },
  );
}

async function promote(
  transaction: PromoteRecorder,
  plan: PromotePlan,
): Promise<ChangeEnding> {
  const again = plan.catalogue.artifact(plan.preview.key);
  if (again.kind !== "found")
    return {
      kind: "refused",
      causeCode: "DOMAIN_STATE_UNREADABLE",
      message: `The record of ${plan.preview.key.text} cannot be read inside its lock. Repair the record that state report names, then run artifact promote ${plan.preview.key.text} again.`,
    };
  if (again.value.stage === "final")
    return {
      kind: "refused",
      causeCode: "DOMAIN_ARTIFACT_NOT_PREVIEW",
      message: `${plan.preview.key.text} became final while this command waited for its lock. Publish it with episode publish ${plan.preview.key.text} --feed <name>.`,
    };
  const { becomesFinal } = artifactKinds[plan.preview.kind];
  const { ending, made } = await finalSteps[becomesFinal](transaction, plan);
  if (made !== null) await keepAndRecord(transaction, plan, made);
  return ending;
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
      const work = keepEnding<ChangeEnding>(causeFrom);
      const outcome = await state.transaction(
        context.state,
        {
          command: identity,
          scope: jobCoordination(key, start.studio),
          facts: { artifact: key.text },
          supersedeUnresolved: true,
        },
        (transaction) =>
          work.run(() =>
            promote(transaction, {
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
      const facts = { idempotencyKey: key.text };
      if (proof.transactionState === "unchanged") {
        const refused = unchangedRefusal(work.result(), nothing);
        return refuse(refused.causeCode, refused.message);
      }
      if (proof.transactionState === "partially-completed") {
        const ended = endingMessage(outcome, work.result(), rerun);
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
            message: `Promoting ${key.text} ${unknownText(outcome, work.result(), rerun)}`,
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
