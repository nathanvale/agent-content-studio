import type { RecordedEffect } from "agent-cli-kernel";
import type { ScopeDeclaration } from "agent-cli-kernel/addons/state";
import { artifactKinds } from "../artifact/rules.ts";
import { contentSha256Of } from "../catalogue/artifact-record.ts";
import type { ArtifactContent } from "../catalogue/artifact-record.ts";
import type { ArtifactRecord, Catalogue } from "../catalogue/catalogue.ts";
import type { KeepCopy } from "../keep/rules.ts";
import type { KeepPort } from "../shared/ports.ts";
import { completedFrom } from "./change-ending.ts";
import type { ChangeEnding, NotRun } from "./change-ending.ts";
import { artifactRemoveRefusal } from "./meme-remove-text.ts";
import { keepReadyRefusal } from "./preflight.ts";
import type { PromoteLocks } from "./promote-locks.ts";
import type { CauseRefused, startStudio } from "./preflight.ts";
import { keepReadableEffect } from "./readable-promote.ts";
import type {
  ReadableCopySaved,
  ReadableCopyTarget,
} from "./readable-promote.ts";

type PromoteEffect =
  | "job.start"
  | "keep.copy"
  | "keep.readable"
  | "pack.lock"
  | "record.final";

export type FinalChange = {
  record<T>(
    effect: PromoteEffect,
    operation: (recorded: RecordedEffect<PromoteEffect>) => Promise<T>,
    readBack: (result: T) => Promise<boolean>,
  ): Promise<T>;
  notNeeded(input: {
    readonly effect: "job.start" | "keep.readable" | "pack.lock";
    readonly reason: string;
  }): Promise<void>;
};

type PromoteStepEnding =
  | ChangeEnding
  | { readonly kind: "yes-mismatch"; readonly message: string };

export type PromoteEnding =
  | PromoteStepEnding
  | { readonly kind: "image-final"; readonly message: string }
  | {
      readonly kind: "being-removed";
      readonly causeCode: "DOMAIN_RUN_USED" | "DOMAIN_STATE_UNREADABLE";
      readonly message: string;
    };

export function promoteEndingOf(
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

type FinalBytes = {
  readonly bytes: Uint8Array;
  readonly path: string;
  readonly copy: KeepCopy;
  readonly parts: ArtifactContent;
  readonly beforeKeep?: (() => Promise<void>) | undefined;
  readonly readable?: ReadableCopyTarget | null;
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
      readonly readable?: ReadableCopyTarget | null;
      readonly start: () => Promise<FinalStart>;
    }
  | CauseRefused<
      | "DOMAIN_STATE_UNREADABLE"
      | "DOMAIN_KEEP_REFUSED"
      | "DOMAIN_YES_MISMATCH"
      | "DOMAIN_YES_UNEXPECTED"
      | "DOMAIN_DESCRIPTION_REFUSED"
    >;

export type KeepPlan = {
  readonly keep: KeepPort;
  readonly keepEffect: {
    current: RecordedEffect<PromoteEffect> | undefined;
  };
  readonly readableSaved: {
    current: ReadableCopySaved | null;
  };
  readonly readable: ReadableCopyTarget | null;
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

type PromotePlan = KeepPlan & {
  readonly step: FinalStep;
  readonly rerun: string;
};

function readableNotNeededReason(kind: ArtifactRecord["kind"]): string {
  switch (kind) {
    case "meme-image":
      return "No memes-folder Setting is set.";
    case "infographic":
      return "No infographics-folder Setting is set.";
    case "audio-overview":
      return "Audio overviews do not have a readable copy.";
    default: {
      const unhandled: never = kind;
      return unhandled;
    }
  }
}

export async function runPromoteTransaction(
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
  if (plan.readable === null)
    await transaction.notNeeded({
      effect: "keep.readable",
      reason: readableNotNeededReason(plan.preview.kind),
    });
  const { ending, made } = await plan.step(transaction, again.value);
  if (made !== null) await keepAndRecord(transaction, plan, made);
  return ending;
}

async function keepAndRecord(
  transaction: FinalChange,
  plan: KeepPlan,
  { bytes, path, copy, parts, beforeKeep, readable }: FinalBytes,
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
  const readableTarget = readable ?? plan.readable;
  if (readableTarget !== null) {
    const placed = await keepReadableEffect(transaction, plan, readableTarget);
    if (placed.kind === "unconfirmed") return;
    plan.readableSaved.current = placed.saved;
  }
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
