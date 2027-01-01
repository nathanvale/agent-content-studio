import { lstatSync } from "node:fs";
import { ArtifactKey, requestKeyFor } from "../artifact/rules.ts";
import type { RunKey } from "../artifact/rules.ts";
import { hasRunNumber, parseMemeRun } from "../artifact/run-numbers.ts";
import type { PlannedMeme } from "./meme-archetype.ts";
import type { MemeImageRecord } from "../catalogue/artifact-record.ts";
import type { ActiveRunRecord } from "../catalogue/run-record.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import { imageRunStudioChanged, storedReferencesOf } from "../concept/rules.ts";
import type { ImageRequest, ImageRunStudio } from "../concept/rules.ts";
import {
  answerMatchesBytes,
  storedMemeAnswerOf,
} from "../handed-in/answer-picture.ts";
import type { AnswerPicture } from "../handed-in/answer-picture.ts";
import { handedInPathFor } from "../handed-in/image-studio.ts";
import { sha256Of } from "../keep/rules.ts";
import type {
  ImageResult,
  ImageStudioPort,
  ImageYes,
} from "../shared/ports.ts";
import { completedFrom } from "./change-ending.ts";
import type { EndingCause, NotRun } from "./change-ending.ts";
import {
  leftRunText,
  memeRemoveRefusal,
  runRemoveRefusal,
} from "./meme-remove-text.ts";
import { reserveDrawSpending, settleDrawSpending } from "./draw-spending.ts";
import { askStudio, memeDraw } from "./meme-draw.ts";
import type { MemeChange, MemePrograms } from "./meme-draw.ts";
import { findRun, listMemeRunNames, runMatchesStudio } from "./meme-state.ts";
import type { SpendingClock } from "../spending/rules.ts";
import type { SpendingErrorCode } from "../spending/store.ts";

const defaultAskedBy = "me";

type RunRefused = {
  readonly kind: "refused";
  readonly causeCode:
    | "DOMAIN_RUN_USED"
    | "DOMAIN_RUN_LABEL_CHANGED"
    | "DOMAIN_STATE_UNREADABLE"
    | "DOMAIN_IMAGE_EARLY"
    | SpendingErrorCode;
  readonly message: string;
};

export type MemeEnding =
  | NotRun
  | EndingCause
  | RunRefused
  | { readonly kind: "unrecorded" }
  | { readonly kind: "answered"; readonly answer: ImageResult }
  | { readonly kind: "saved"; readonly artifact: MemeImageRecord };

type MemePlan = {
  readonly studio: ImageStudioPort;
  readonly imageStudio: ImageRunStudio;
  readonly catalogue: Catalogue;
  readonly clock: SpendingClock;
  readonly composed: PlannedMeme;
  readonly request: ImageRequest;
  readonly requestSha256: string;
  readonly yes: ImageYes;
  readonly conceptBytes: Uint8Array;
  readonly answerPicture: AnswerPicture | null;
  readonly askedBy: string | undefined;
  readonly signal: AbortSignal;
  readonly programs?: MemePrograms;
};

function commandNote(studio: ImageStudioPort): string {
  return studio.capabilities.kind === "draw"
    ? " This command sent nothing to an image Studio and spent nothing."
    : "";
}

type FoundRun = Extract<ReturnType<typeof findRun>, { readonly kind: "found" }>;

function blockFoundRun(
  found: Omit<FoundRun, "record"> & { readonly record: ActiveRunRecord },
  given: Pick<
    MemePlan,
    "studio" | "imageStudio" | "request" | "requestSha256" | "askedBy"
  >,
  used: (message: string) => RunRefused,
  note: string,
  tryAgainNote: string,
): RunRefused | null {
  const { run } = given.request;
  if (!runMatchesStudio(found.record, given.studio))
    return used(
      found.record.imageStudio.kind === "hand-in"
        ? `Run ${run.text} is for a handed-in picture, not the wired image Studio.`
        : `Run ${run.text} is for image Studio ${found.record.imageStudio.studio}, not the wired Adapter.`,
    );
  if (
    found.record.requestSha256 !== given.requestSha256 ||
    imageRunStudioChanged(found.record.imageStudio, given.imageStudio)
  )
    return used(`Run ${run.text} was started with a different request.`);
  if (found.artifact !== null)
    return used(`Run ${run.text} already has its picture.`);
  return given.askedBy === undefined || given.askedBy === found.record.askedBy
    ? null
    : {
        kind: "refused",
        causeCode: "DOMAIN_RUN_LABEL_CHANGED",
        message: `Run ${run.text} was asked for by ${found.record.askedBy}, not ${given.askedBy}.${note}${tryAgainNote}`,
      };
}

function earlyPictureBlock(
  folder: string,
  run: RunKey,
  number: number,
): RunRefused | null {
  const expectedPath = handedInPathFor(folder, run);
  try {
    lstatSync(expectedPath);
    return {
      kind: "refused",
      causeCode: "DOMAIN_IMAGE_EARLY",
      message: `A file is already at ${expectedPath} before try ${String(number)} started. Move that file away, run the same meme make command once, then save the picture.`,
    };
  } catch (error) {
    const code: unknown = Reflect.get(Object(error), "code");
    if (code === "ENOENT") return null;
    if (typeof code === "string")
      return {
        kind: "refused",
        causeCode: "DOMAIN_IMAGE_EARLY",
        message: `The hand-in path ${expectedPath} could not be checked (${code}) before try ${String(number)} started. Make ${folder} a folder that can be read, then run the same meme make command again.`,
      };
    throw error;
  }
}

async function blockMissingRun(
  catalogue: Catalogue,
  studio: MemePlan["studio"],
  run: RunKey,
  used: (message: string) => RunRefused,
): Promise<RunRefused | null> {
  if (catalogue.job(requestKeyFor(run.text, "preview")).kind !== "missing")
    return used(`Run ${run.text} belongs to another kind of Artifact.`);
  const listed = await listMemeRunNames(catalogue);
  if (!listed.ok)
    return {
      kind: "refused",
      causeCode: "DOMAIN_STATE_UNREADABLE",
      message: listed.message,
    };
  if (
    hasRunNumber({
      run,
      runNames: listed.runs,
      artifactNames: listed.artifacts,
    })
  )
    return used(`Run ${run.text} already has files in user state.`);
  const { number } = parseMemeRun(run);
  const removal = memeRemoveRefusal(catalogue, run, listed);
  if (removal !== null) return used(removal);
  return number >= 2 && studio.capabilities.kind === "hand-in"
    ? earlyPictureBlock(studio.capabilities.folder, run, number)
    : null;
}

export async function runBlock(
  catalogue: Catalogue,
  given: Pick<
    MemePlan,
    "studio" | "imageStudio" | "request" | "requestSha256" | "askedBy"
  >,
): Promise<RunRefused | null> {
  const { run } = given.request;
  const parsedTry = parseMemeRun(run);
  const note = commandNote(given.studio);
  const foundTryAgainNote =
    parsedTry.number >= 2
      ? ` Run meme make plan --try-again ${run.text} to plan a new try.`
      : "";
  const missingTryAgainNote =
    parsedTry.number >= 2
      ? ` Run meme make plan --try-again with any try of ${parsedTry.meme.text} that meme look can read to plan a new try.`
      : "";
  const used = (message: string, tryAgainNote: string): RunRefused => ({
    kind: "refused",
    causeCode: "DOMAIN_RUN_USED",
    message: `${message}${note}${tryAgainNote}`,
  });
  const found = findRun(catalogue, run);
  switch (found.kind) {
    case "unreadable":
      return {
        kind: "refused",
        causeCode: "DOMAIN_STATE_UNREADABLE",
        message: found.reason,
      };
    case "missing":
      return blockMissingRun(catalogue, given.studio, run, (message) =>
        used(message, missingTryAgainNote),
      );
    case "found": {
      const { record } = found;
      if (record.kind === "left") {
        const listed = await listMemeRunNames(catalogue);
        return listed.ok
          ? used(leftRunText(catalogue, run, listed), "")
          : { ...listed, kind: "refused" };
      }
      const removal = await runRemoveRefusal(catalogue, run, `Run ${run.text}`);
      if (removal !== null) return { ...removal, kind: "refused" };
      return blockFoundRun(
        { ...found, record },
        given,
        (message) => used(message, foundTryAgainNote),
        note,
        foundTryAgainNote,
      );
    }
    default: {
      const unhandled: never = found;
      return unhandled;
    }
  }
}

async function recordRun(
  transaction: MemeChange,
  plan: MemePlan,
): Promise<ActiveRunRecord | null> {
  const { catalogue, request, requestSha256, imageStudio } = plan;
  const askedBy = plan.askedBy ?? defaultAskedBy;
  const { run } = request;
  const seen: { record: ActiveRunRecord | null } = { record: null };
  await completedFrom(
    (readBack) =>
      transaction.record(
        "meme.begin",
        () =>
          catalogue.createRun({
            kind: "active",
            run,
            requestSha256,
            askedBy,
            imageStudio,
          }),
        readBack,
      ),
    () => {
      const back = catalogue.run(run);
      if (
        back.kind === "found" &&
        back.value.kind === "active" &&
        back.value.requestSha256 === requestSha256 &&
        !imageRunStudioChanged(back.value.imageStudio, imageStudio)
      )
        seen.record = back.value;
      return Promise.resolve(seen.record !== null);
    },
  );
  return seen.record;
}

async function answerStands(
  plan: MemePlan,
  answer: ImageResult,
): Promise<boolean> {
  if (answer.kind === "in-doubt") return false;
  const look = await plan.studio.look(plan.request.run);
  if (answer.kind === "refused")
    return look.kind !== "drawing" && look.kind !== "in-doubt";
  if (answer.kind === "done")
    return (
      look.kind === "done" && sha256Of(look.image) === sha256Of(answer.image)
    );
  return look.kind === answer.kind;
}

function provenanceFor(
  plan: MemePlan,
  askedBy: string,
  answer: Extract<ImageResult, { readonly kind: "done" }>,
): MemeImageRecord["provenance"] {
  const conceptSha256 = sha256Of(plan.conceptBytes);
  const { style, items, finishedPrompt } = plan.composed;
  const settings = plan.composed.savedSettings ?? plan.composed.settings;
  const references = storedReferencesOf(plan.request.references);
  const answerField =
    plan.answerPicture === null
      ? {}
      : { answers: storedMemeAnswerOf(plan.answerPicture) };
  switch (answer.form) {
    case "drawn": {
      if (plan.studio.capabilities.kind !== "draw")
        throw new Error("A hand-in Adapter returned a drawn picture.");
      return {
        kind: "drawn",
        conceptSha256,
        requestSha256: plan.requestSha256,
        sent: answer.sent,
        studio: plan.studio.capabilities.studio,
        askedBy,
        costUsCents: answer.usage.usCents,
        ...(answer.usage.costFrom === "estimate"
          ? { costFrom: "estimate" as const }
          : {}),
        settings,
        style,
        items,
        references,
        ...answerField,
      };
    }
    case "handed-in": {
      if (plan.imageStudio.kind !== "hand-in")
        throw new Error("A drawing Adapter returned a handed-in picture.");
      return {
        kind: "handed-in",
        conceptSha256,
        finishedPrompt,
        madeWith: plan.imageStudio.madeWith,
        digitalSourceType: plan.imageStudio.digitalSourceType,
        askedBy,
        settings,
        style,
        items,
        references,
        ...answerField,
      };
    }
    default: {
      const unhandled: never = answer;
      return unhandled;
    }
  }
}

async function savePreview(
  transaction: MemeChange,
  plan: MemePlan,
  askedBy: string,
  answer: Extract<ImageResult, { readonly kind: "done" }>,
): Promise<MemeImageRecord> {
  const { catalogue, request, conceptBytes } = plan;
  const key = ArtifactKey.forRun(request.run);
  const artifact: MemeImageRecord = {
    key,
    kind: "meme-image",
    stage: "preview",
    imageSha256: sha256Of(answer.image),
    provenance: provenanceFor(plan, askedBy, answer),
    kept: null,
  };
  await transaction.record(
    "record.preview",
    async () => {
      await catalogue.writeBytes(catalogue.conceptPath(key), conceptBytes);
      for (let index = 0; index < request.references.length; index += 1) {
        const reference = request.references[index];
        if (reference !== undefined)
          await catalogue.writeBytes(
            catalogue.referencePath(key, index + 1),
            reference.bytes,
          );
      }
      await catalogue.writeBytes(
        catalogue.imagePath(key, "preview"),
        answer.image,
      );
      await catalogue.writeArtifact(artifact);
    },
    () => {
      const back = catalogue.artifact(key);
      const bytes = catalogue.readBytes(catalogue.imagePath(key, "preview"));
      const referencesMatch = request.references.every((reference, index) => {
        const saved = catalogue.readBytes(
          catalogue.referencePath(key, index + 1),
        );
        return (
          saved.kind === "read" && sha256Of(saved.bytes) === reference.sha256
        );
      });
      return Promise.resolve(
        back.kind === "found" &&
          bytes.kind === "read" &&
          sha256Of(bytes.bytes) === artifact.imageSha256 &&
          referencesMatch,
      );
    },
  );
  return artifact;
}

function originalReturnedAnswer(
  plan: MemePlan,
  original: string,
  answer: Extract<ImageResult, { readonly kind: "done" }>,
): ImageResult {
  if (answer.form === "drawn") {
    const about = answer.usage.costFrom === "estimate" ? "about " : "";
    return {
      kind: "failed",
      causeCode: "original-returned",
      message: `The picture matches the original ${JSON.stringify(original)}, so it cannot be saved as the answer. It cost ${about}${String(answer.usage.usCents)} US cents`,
      sent: true,
      paid: "yes",
      usage: answer.usage,
    };
  }
  return {
    kind: "refused",
    cause: `The picture matches the original ${JSON.stringify(original)}, so it cannot be saved as the answer`,
    repair:
      plan.studio.capabilities.kind === "hand-in"
        ? `Save your own answer picture at ${handedInPathFor(plan.studio.capabilities.folder, plan.request.run)}, then run the same meme make command again`
        : "Run meme make plan for a new Run to draw a different picture",
  };
}

export async function runMeme(
  transaction: MemeChange,
  plan: MemePlan,
): Promise<MemeEnding> {
  const { studio, catalogue, clock, request, signal } = plan;
  const blocked = await runBlock(catalogue, plan);
  if (blocked !== null) return blocked;
  const record = await recordRun(transaction, plan);
  if (record === null) return { kind: "unrecorded" };
  const draw = memeDraw(studio, request);
  const prepared = await reserveDrawSpending({
    transaction,
    catalogue,
    clock,
    draw,
    signal,
  });
  if (!prepared.ok)
    return {
      kind: "refused",
      causeCode: prepared.causeCode,
      message: prepared.message,
    };
  const seen = { stands: false };
  const answer = await transaction.record<ImageResult>(
    "image.ask",
    (effect) => askStudio(plan, effect),
    async (given) => {
      seen.stands = await answerStands(plan, given);
      return seen.stands;
    },
  );
  await settleDrawSpending({
    transaction,
    catalogue,
    clock,
    draw,
    answer,
    isFresh: prepared.isFresh,
    signal,
  });
  if (!seen.stands || answer.kind === "drawing")
    return { kind: "answered", answer };
  if (answer.kind === "done") {
    if (
      plan.answerPicture !== null &&
      answerMatchesBytes(plan.answerPicture, answer.image)
    ) {
      await transaction.notNeeded({
        effect: "record.preview",
        reason: "The returned picture matches the original meme.",
      });
      return {
        kind: "answered",
        answer: originalReturnedAnswer(
          plan,
          plan.answerPicture.original,
          answer,
        ),
      };
    }
    return {
      kind: "saved",
      artifact: await savePreview(transaction, plan, record.askedBy, answer),
    };
  }
  await transaction.notNeeded({
    effect: "record.preview",
    reason:
      answer.kind === "waiting"
        ? "There is no handed-in picture to save yet."
        : "The image Studio gave no picture to save.",
  });
  return { kind: "answered", answer };
}
