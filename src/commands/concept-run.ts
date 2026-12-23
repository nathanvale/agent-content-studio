import {
  ArtifactKey,
  artifactKinds,
  requestKeyFor,
} from "../artifact/rules.ts";
import type { RunKey } from "../artifact/rules.ts";
import type { ConceptRecord } from "../catalogue/artifact-record.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import type { ConceptRequest } from "../concept/rules.ts";
import { sha256Of } from "../keep/rules.ts";
import type { ConceptResult, ConceptStudioPort } from "../shared/ports.ts";
import { completedFrom } from "./change-ending.ts";
import type { EndingCause, NotRun } from "./change-ending.ts";
import { findRun } from "./concept-state.ts";
import { settingsFor } from "./settings.ts";

type ConceptRecorder = {
  record<T>(
    effect: "meme.begin" | "picture.ask" | "record.preview",
    operation: () => Promise<T>,
    readBack: (result: T) => Promise<boolean>,
  ): Promise<T>;
  notNeeded(input: {
    readonly effect: "record.preview";
    readonly reason: string;
  }): Promise<void>;
};

type RunRefused = {
  readonly kind: "refused";
  readonly causeCode: "DOMAIN_RUN_USED" | "DOMAIN_STATE_UNREADABLE";
  readonly message: string;
};

export type ConceptEnding =
  | NotRun
  | EndingCause
  | RunRefused
  | { readonly kind: "unrecorded" }
  | { readonly kind: "answered"; readonly answer: ConceptResult }
  | { readonly kind: "saved"; readonly artifact: ConceptRecord };

type ConceptPlan = {
  readonly studio: ConceptStudioPort;
  readonly catalogue: Catalogue;
  readonly request: ConceptRequest;
  readonly requestSha256: string;
  readonly conceptBytes: Uint8Array;
  readonly askedBy: string;
  readonly signal: AbortSignal;
};

export function runBlock(
  catalogue: Catalogue,
  run: RunKey,
  requestSha256: string,
): RunRefused | null {
  const used = (message: string) =>
    ({ kind: "refused", causeCode: "DOMAIN_RUN_USED", message }) as const;
  const found = findRun(catalogue, run);
  switch (found.kind) {
    case "unreadable":
      return {
        kind: "refused",
        causeCode: "DOMAIN_STATE_UNREADABLE",
        message: found.reason,
      };
    case "missing":
      return catalogue.job(requestKeyFor(run.text, "preview")).kind ===
        "missing" &&
        catalogue.artifact(ArtifactKey.forRun(run)).kind === "missing"
        ? null
        : used(`Run ${run.text} belongs to another kind of Artifact.`);
    case "found":
      if (found.record.requestSha256 !== requestSha256)
        return used(`Run ${run.text} was started with a different request.`);
      return found.artifact === null
        ? null
        : used(`Run ${run.text} already has its picture.`);
    default: {
      const unhandled: never = found;
      return unhandled;
    }
  }
}

async function recordRun(
  transaction: ConceptRecorder,
  plan: ConceptPlan,
): Promise<boolean> {
  const { catalogue, request, requestSha256, askedBy } = plan;
  const { run } = request;
  const recorded = await completedFrom(
    (readBack) =>
      transaction.record(
        "meme.begin",
        () => catalogue.createRun({ run, requestSha256, askedBy }),
        readBack,
      ),
    () => {
      const back = catalogue.run(run);
      return Promise.resolve(
        back.kind === "found" && back.value.requestSha256 === requestSha256,
      );
    },
  );
  return recorded.kind === "confirmed";
}

async function answerStands(
  plan: ConceptPlan,
  answer: ConceptResult,
): Promise<boolean> {
  if (answer.kind === "in-doubt") return false;
  const look = await plan.studio.look(plan.request.run);
  if (answer.kind === "refused")
    return look.kind !== "drawing" && look.kind !== "in-doubt";
  if (answer.kind === "done")
    return (
      look.kind === "done" &&
      sha256Of(look.picture) === sha256Of(answer.picture)
    );
  return look.kind === answer.kind;
}

async function savePreview(
  transaction: ConceptRecorder,
  plan: ConceptPlan,
  answer: Extract<ConceptResult, { readonly kind: "done" }>,
): Promise<ConceptRecord> {
  const { catalogue, request, conceptBytes } = plan;
  const key = ArtifactKey.forRun(request.run);
  const settings = settingsFor(artifactKinds["meme-image"].settings, [], null);
  if (!settings.ok) throw new Error(`${settings.cause}. ${settings.repair}`);
  const record = catalogue.run(request.run);
  const artifact: ConceptRecord = {
    key,
    kind: "meme-image",
    stage: "preview",
    pictureSha256: sha256Of(answer.picture),
    provenance: {
      conceptSha256: sha256Of(conceptBytes),
      requestSha256: plan.requestSha256,
      sent: answer.sent,
      studio: plan.studio.capabilities.studio,
      askedBy: record.kind === "found" ? record.value.askedBy : plan.askedBy,
      costUsCents: answer.usage.usCents,
      settings: settings.value,
    },
    kept: null,
  };
  await transaction.record(
    "record.preview",
    async () => {
      await catalogue.writeBytes(catalogue.conceptPath(key), conceptBytes);
      await catalogue.writeBytes(
        catalogue.picturePath(key, "preview"),
        answer.picture,
      );
      await catalogue.writeArtifact(artifact);
    },
    () => {
      const back = catalogue.artifact(key);
      const bytes = catalogue.readBytes(catalogue.picturePath(key, "preview"));
      return Promise.resolve(
        back.kind === "found" &&
          bytes.kind === "read" &&
          sha256Of(bytes.bytes) === artifact.pictureSha256,
      );
    },
  );
  return artifact;
}

export async function runConcept(
  transaction: ConceptRecorder,
  plan: ConceptPlan,
): Promise<ConceptEnding> {
  const { studio, catalogue, request, requestSha256, signal } = plan;
  const blocked = runBlock(catalogue, request.run, requestSha256);
  if (blocked !== null) return blocked;
  if (!(await recordRun(transaction, plan))) return { kind: "unrecorded" };
  const seen = { stands: false };
  const answer = await transaction.record(
    "picture.ask",
    () => studio.draw(request, signal),
    async (given) => {
      seen.stands = await answerStands(plan, given);
      return seen.stands;
    },
  );
  if (!seen.stands || answer.kind === "drawing")
    return { kind: "answered", answer };
  if (answer.kind === "done")
    return {
      kind: "saved",
      artifact: await savePreview(transaction, plan, answer),
    };
  await transaction.notNeeded({
    effect: "record.preview",
    reason: "The image Studio gave no picture to save.",
  });
  return { kind: "answered", answer };
}
