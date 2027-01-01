import type { RecordedEffect } from "agent-cli-kernel";
import type { ScopeDeclaration } from "agent-cli-kernel/addons/state";
import { contentSha256Of } from "../catalogue/artifact-record.ts";
import type { ArtifactContent } from "../catalogue/artifact-record.ts";
import type { ArtifactRecord, Catalogue } from "../catalogue/catalogue.ts";
import type { KeepCopy } from "../keep/rules.ts";
import type { KeepPort } from "../shared/ports.ts";
import { completedFrom } from "./change-ending.ts";
import type { ChangeEnding } from "./change-ending.ts";
import { keepReadyRefusal } from "./preflight.ts";
import type { PromoteLocks } from "./promote-locks.ts";
import type { CauseRefused, startStudio } from "./preflight.ts";

type PromoteEffect = "job.start" | "keep.copy" | "pack.lock" | "record.final";

export type FinalChange = {
  record<T>(
    effect: PromoteEffect,
    operation: (recorded: RecordedEffect<PromoteEffect>) => Promise<T>,
    readBack: (result: T) => Promise<boolean>,
  ): Promise<T>;
  notNeeded(input: {
    readonly effect: "job.start" | "pack.lock";
    readonly reason: string;
  }): Promise<void>;
};

export type PromoteStepEnding =
  | ChangeEnding
  | { readonly kind: "yes-mismatch"; readonly message: string };

type FinalBytes = {
  readonly bytes: Uint8Array;
  readonly path: string;
  readonly copy: KeepCopy;
  readonly parts: ArtifactContent;
  readonly beforeKeep?: (() => Promise<void>) | undefined;
};

export type FinalStep = (
  transaction: FinalChange,
  fresh: ArtifactRecord,
) => Promise<{
  readonly ending: PromoteStepEnding;
  readonly made: FinalBytes | null;
}>;

type FinalStart =
  | {
      readonly ok: true;
      readonly scope: ScopeDeclaration;
      readonly step: FinalStep;
    }
  | Extract<Awaited<ReturnType<typeof startStudio>>, { readonly ok: false }>;

export type FinalPlan =
  | {
      readonly ok: true;
      readonly contentHash?: string;
      readonly copy?: KeepCopy;
      readonly start: () => Promise<FinalStart>;
    }
  | CauseRefused<
      | "DOMAIN_STATE_UNREADABLE"
      | "DOMAIN_YES_MISMATCH"
      | "DOMAIN_YES_UNEXPECTED"
      | "DOMAIN_DESCRIPTION_REFUSED"
    >;

export type KeepPlan = {
  readonly keep: KeepPort;
  readonly keepEffect: {
    current: RecordedEffect<PromoteEffect> | undefined;
  };
  readonly catalogue: Catalogue;
  readonly preview: ArtifactRecord;
  readonly locks: PromoteLocks;
};

async function targetKeepFolder(
  catalogue: Catalogue,
  keep: KeepPort,
  contentHash: string,
): Promise<string | undefined> {
  const existing = catalogue.keepPlace(contentHash);
  if (existing.kind === "unreadable")
    throw new Error(
      `The Keep place record for ${contentHash} is unreadable: ${existing.reason}`,
    );
  if (existing.kind === "found") {
    if (existing.value.folder !== keep.keepFolder) {
      const readiness = await keep.ready(existing.value.folder);
      if (readiness.kind === "refused")
        throw new Error(
          keepReadyRefusal(
            readiness,
            { folder: existing.value.folder, contentHash },
            keep.keepFolder,
          ),
        );
    }
    return existing.value.folder;
  }
  if (keep.keepFolder === undefined) return undefined;
  await catalogue.createKeepPlace({ contentHash, folder: keep.keepFolder });
  const recorded = catalogue.keepPlace(contentHash);
  if (recorded.kind !== "found")
    throw new Error(
      `The Keep place record for ${contentHash} could not be read back after creating it.`,
    );
  if (recorded.value.folder !== keep.keepFolder) {
    const readiness = await keep.ready(recorded.value.folder);
    if (readiness.kind === "refused")
      throw new Error(
        keepReadyRefusal(
          readiness,
          { folder: recorded.value.folder, contentHash },
          keep.keepFolder,
        ),
      );
  }
  return recorded.value.folder;
}

async function lockUsedVersions(
  transaction: FinalChange,
  { change }: PromoteLocks,
): Promise<{ readonly kind: "confirmed" | "unconfirmed" }> {
  return change === null
    ? { kind: "confirmed" }
    : await completedFrom(
        (readBack) =>
          transaction.record(
            "pack.lock",
            () => {
              change.save();
              return Promise.resolve(true);
            },
            readBack,
          ),
        () => Promise.resolve(change.isSaved()),
      );
}

export async function keepAndRecord(
  transaction: FinalChange,
  plan: KeepPlan,
  { bytes, path, copy, parts, beforeKeep }: FinalBytes,
): Promise<void> {
  const { catalogue, keep } = plan;
  const { key } = plan.preview;
  const locked = await lockUsedVersions(transaction, plan.locks);
  if (locked.kind === "unconfirmed") return;
  const kept = await completedFrom<Awaited<ReturnType<KeepPort["put"]>>>(
    (readBack) =>
      transaction.record(
        "keep.copy",
        async (recorded) => {
          plan.keepEffect.current = recorded;
          try {
            await beforeKeep?.();
            const existing = await keep.find(copy);
            if (existing !== undefined) return existing;
            const folder = await targetKeepFolder(
              catalogue,
              keep,
              copy.contentHash,
            );
            return await keep.put(copy, folder);
          } finally {
            plan.keepEffect.current = undefined;
          }
        },
        readBack,
      ),
    async () => (await keep.find(copy)) !== undefined,
  );
  if (kept.kind === "unconfirmed") return;
  const stored = kept.value;
  const record: ArtifactRecord = {
    key,
    stage: "final",
    ...parts,
    kept: {
      name: stored.name,
      contentHash: stored.contentHash,
      place: stored.place,
      ...(copy.madeBy === undefined ? {} : { madeBy: copy.madeBy }),
    },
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
