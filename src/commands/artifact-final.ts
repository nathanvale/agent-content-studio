import type { RecordedEffect } from "agent-cli-kernel";
import type { ScopeDeclaration } from "agent-cli-kernel/addons/state";
import { contentSha256Of } from "../catalogue/artifact-record.ts";
import type { ArtifactContent } from "../catalogue/artifact-record.ts";
import type { ArtifactRecord, Catalogue } from "../catalogue/catalogue.ts";
import { keepCopyFor } from "../keep/rules.ts";
import type { KeepPort } from "../shared/ports.ts";
import { completedFrom } from "./change-ending.ts";
import type { ChangeEnding } from "./change-ending.ts";
import type { CauseRefused } from "./preflight.ts";
import type { keepFor, startStudio } from "./preflight.ts";

type PromoteEffect = "job.start" | "keep.copy" | "record.final";

export type FinalChange = {
  record<T>(
    effect: PromoteEffect,
    operation: (recorded: RecordedEffect<PromoteEffect>) => Promise<T>,
    readBack: (result: T) => Promise<boolean>,
  ): Promise<T>;
  notNeeded(input: {
    readonly effect: "job.start";
    readonly reason: string;
  }): Promise<void>;
};

type FinalBytes = {
  readonly bytes: Uint8Array;
  readonly path: string;
  readonly madeFrom: string;
  readonly parts: ArtifactContent;
};

export type FinalStep = (transaction: FinalChange) => Promise<{
  readonly ending: ChangeEnding;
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
  | { readonly ok: true; readonly start: () => Promise<FinalStart> }
  | CauseRefused<"DOMAIN_STATE_UNREADABLE">;

export type KeepPlan = {
  readonly keep: KeepPort;
  readonly keepEffect: Parameters<typeof keepFor>[2];
  readonly catalogue: Catalogue;
  readonly preview: ArtifactRecord;
};

export async function keepAndRecord(
  transaction: FinalChange,
  plan: KeepPlan,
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
