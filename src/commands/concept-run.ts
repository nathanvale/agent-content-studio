import {
  ArtifactKey,
  artifactKinds,
  requestKeyFor,
} from "../artifact/rules.ts";
import type { ConceptRecord } from "../catalogue/artifact-record.ts";
import type { RunRecord } from "../catalogue/run-record.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import type { ConceptRequest } from "../concept/rules.ts";
import { sha256Of } from "../keep/rules.ts";
import type { ConceptResult, ConceptStudioPort } from "../shared/ports.ts";
import { completedFrom } from "./change-ending.ts";
import type { EndingCause, NotRun } from "./change-ending.ts";
import { findRun } from "./concept-state.ts";
import { settingsFor } from "./settings.ts";

const defaultAskedBy = "me";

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
  readonly causeCode:
    | "DOMAIN_RUN_USED"
    | "DOMAIN_RUN_LABEL_CHANGED"
    | "DOMAIN_STATE_UNREADABLE";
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
  readonly askedBy: string | undefined;
  readonly signal: AbortSignal;
};

export function runBlock(
  catalogue: Catalogue,
  given: Pick<ConceptPlan, "request" | "requestSha256" | "askedBy">,
): RunRefused | null {
  const { requestSha256, askedBy } = given;
  const { run } = given.request;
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
      if (found.artifact !== null)
        return used(`Run ${run.text} already has its picture.`);
      return askedBy === undefined || askedBy === found.record.askedBy
        ? null
        : {
            kind: "refused",
            causeCode: "DOMAIN_RUN_LABEL_CHANGED",
            message: `Run ${run.text} was asked for by ${found.record.askedBy}, not ${askedBy}. Nothing was sent.`,
          };
    default: {
      const unhandled: never = found;
      return unhandled;
    }
  }
}

async function recordRun(
  transaction: ConceptRecorder,
  plan: ConceptPlan,
): Promise<RunRecord | null> {
  const { catalogue, request, requestSha256 } = plan;
  const askedBy = plan.askedBy ?? defaultAskedBy;
  const { run } = request;
  const seen: { record: RunRecord | null } = { record: null };
  await completedFrom(
    (readBack) =>
      transaction.record(
        "meme.begin",
        () => catalogue.createRun({ run, requestSha256, askedBy }),
        readBack,
      ),
    () => {
      const back = catalogue.run(run);
      if (back.kind === "found" && back.value.requestSha256 === requestSha256)
        seen.record = back.value;
      return Promise.resolve(seen.record !== null);
    },
  );
  return seen.record;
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
  askedBy: string,
  answer: Extract<ConceptResult, { readonly kind: "done" }>,
): Promise<ConceptRecord> {
  const { catalogue, request, conceptBytes } = plan;
  const key = ArtifactKey.forRun(request.run);
  const settings = settingsFor(artifactKinds["meme-image"].settings, [], null);
  if (!settings.ok) throw new Error(`${settings.cause}. ${settings.repair}`);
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
      askedBy,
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
  const { studio, catalogue, request, signal } = plan;
  const blocked = runBlock(catalogue, plan);
  if (blocked !== null) return blocked;
  const record = await recordRun(transaction, plan);
  if (record === null) return { kind: "unrecorded" };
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
      artifact: await savePreview(transaction, plan, record.askedBy, answer),
    };
  await transaction.notNeeded({
    effect: "record.preview",
    reason: "The image Studio gave no picture to save.",
  });
  return { kind: "answered", answer };
}
