import type { RecordedEffect } from "agent-cli-kernel";
import type { ScopeDeclaration } from "agent-cli-kernel/addons/state";
import type { ArtifactContent } from "../catalogue/artifact-record.ts";
import type { ChangeEnding } from "./change-ending.ts";
import type { CauseRefused } from "./preflight.ts";
import type { startStudio } from "./preflight.ts";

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

export type FinalBytes = {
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
