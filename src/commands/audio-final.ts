import type { ProgramsCapability } from "agent-cli-kernel";
import { requestKeyFor } from "../artifact/rules.ts";
import type { AudioOverviewRecord } from "../catalogue/artifact-record.ts";
import { keepCopyFor, sha256Of, studioMarkOf } from "../keep/rules.ts";
import type { FinalChange, FinalPlan, FinalStep } from "./artifact-final.ts";
import { startStudio } from "./preflight.ts";
import { sourceOf } from "./promote-checks.ts";
import { jobCoordination, recordAndWait } from "./studio-job.ts";
import type { Wiring } from "./wiring.ts";

export type AudioPlan = Parameters<typeof recordAndWait>[1] & {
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
        madeBy: studioMarkOf(parts.provenance.studio),
      }),
      parts,
    },
  };
}

export type StudioPrograms = {
  readonly inspect: ProgramsCapability["inspect"];
};

export function audioFinal(
  wiring: Wiring,
  plan: Pick<
    AudioPlan,
    "catalogue" | "preview" | "settings" | "timeoutSeconds" | "signal"
  > &
    StudioPrograms,
): FinalPlan {
  const { catalogue, preview, settings } = plan;
  const snapshot = sourceOf(catalogue, preview);
  if (!snapshot.ok) return snapshot;
  const { source } = snapshot;
  const requestKey = requestKeyFor(preview.key.text, "final");
  return {
    ok: true,
    start: async () => {
      const start = await startStudio(wiring.ports, plan.inspect, catalogue, {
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
