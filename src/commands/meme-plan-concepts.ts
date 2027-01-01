import type { ResolvedMeme } from "../archetype/compose.ts";
import type { RunKey } from "../artifact/rules.ts";
import { planSha256Of, requestJson } from "../concept/rules.ts";
import type {
  Concept,
  ImageRequest,
  ImageRunStudio,
  ReferenceRole,
} from "../concept/rules.ts";
import { storedMemeAnswerOf } from "../handed-in/answer-picture.ts";
import type { AnswerPicture } from "../handed-in/answer-picture.ts";
import { handedInPathFor } from "../handed-in/image-studio.ts";
import { offLimitsMessageFor } from "../off-limits/rules.ts";
import type { OffLimitsAnswer } from "../off-limits/rules.ts";
import type { ImageStudioPort } from "../shared/ports.ts";
import { memePlanFields } from "./meme-archetype.ts";
import { conceptFrom, conceptRealPath } from "./meme-flags.ts";
import type { CauseRefused } from "./preflight.ts";

const maxPlanConcepts = 3;

type LoadedPlanConcept = {
  readonly number: number;
  readonly conceptPath: string;
  readonly run: RunKey;
  readonly concept: Concept;
};

type PlannedReferenceView = {
  readonly role: ReferenceRole;
  readonly sha256: string;
  readonly path: string;
};

export type MemePlanEntry = {
  readonly number: number;
  readonly conceptPath: string;
  readonly caption: string;
  readonly isNew: boolean;
  readonly usCents: number | null;
  readonly offLimits: OffLimitsAnswer;
  readonly data: ReturnType<typeof planConceptFields>;
};

function sortedUnique(values: readonly string[]): readonly string[] {
  return [...new Set(values)].toSorted();
}

function conceptSignatureOf(concept: Concept): string {
  return JSON.stringify({
    caption: concept.caption,
    scene: concept.scene,
    size: concept.size,
    joke:
      concept.joke === null
        ? null
        : {
            ...concept.joke,
            target: sortedUnique(concept.joke.target),
          },
    answers: concept.answers,
    items: {
      characters: sortedUnique(concept.items.characters),
      props: sortedUnique(concept.items.props),
      places: sortedUnique(concept.items.places),
    },
  });
}

export function planConceptMessage(
  multiple: boolean,
  number: number,
  conceptPath: string,
  message: string,
): string {
  return multiple
    ? `Choice ${String(number)} (${conceptPath}): ${message}`
    : message;
}

function recordDistinctChoice(input: {
  readonly conceptPath: string;
  readonly workingFolder: string;
  readonly number: number;
  readonly concept: Concept;
  readonly seenPaths: Map<string, number>;
  readonly seenConcepts: Map<string, number>;
}): CauseRefused<"DOMAIN_CONCEPT_UNREADABLE"> | undefined {
  const {
    conceptPath,
    workingFolder,
    number,
    concept,
    seenPaths,
    seenConcepts,
  } = input;
  const canonicalPath = conceptRealPath(conceptPath, workingFolder, number);
  if (!canonicalPath.ok) return canonicalPath;
  const priorPath = seenPaths.get(canonicalPath.path);
  if (priorPath !== undefined)
    return {
      ok: false,
      causeCode: "DOMAIN_CONCEPT_UNREADABLE",
      message: `Choices ${String(priorPath)} and ${String(number)} use the same Concept file (${conceptPath}). Pass distinct Concept files.`,
    };
  seenPaths.set(canonicalPath.path, number);
  const signature = conceptSignatureOf(concept);
  const priorConcept = seenConcepts.get(signature);
  if (priorConcept !== undefined)
    return {
      ok: false,
      causeCode: "DOMAIN_CONCEPT_UNREADABLE",
      message: `Choices ${String(priorConcept)} and ${String(number)} have the same Concept. Pass distinct Concepts for each choice.`,
    };
  seenConcepts.set(signature, number);
  return undefined;
}

export function readPlanConcepts(
  conceptPaths: readonly string[],
  workingFolder: string,
  mintRunKey: () => string | RunKey,
):
  | { readonly ok: true; readonly concepts: readonly LoadedPlanConcept[] }
  | CauseRefused<"DOMAIN_CONCEPT_UNREADABLE" | "DOMAIN_RUN_KEY_INVALID"> {
  if (conceptPaths.length === 0 || conceptPaths.length > maxPlanConcepts)
    return {
      ok: false,
      causeCode: "DOMAIN_CONCEPT_UNREADABLE",
      message: `Pass 1 to ${String(maxPlanConcepts)} --concept files (got ${String(conceptPaths.length)}).`,
    };
  const multiple = conceptPaths.length > 1;
  const loaded: LoadedPlanConcept[] = [];
  const seenPaths = new Map<string, number>();
  const seenConcepts = new Map<string, number>();
  for (let index = 0; index < conceptPaths.length; index += 1) {
    const conceptPath = conceptPaths[index];
    if (conceptPath === undefined) continue;
    const number = index + 1;
    const found = conceptFrom(mintRunKey(), conceptPath, workingFolder);
    if (!found.ok)
      return {
        ok: false,
        causeCode: found.causeCode,
        message: planConceptMessage(
          multiple,
          number,
          conceptPath,
          found.message,
        ),
      };
    if (multiple) {
      const duplicate = recordDistinctChoice({
        conceptPath,
        workingFolder,
        number,
        concept: found.concept,
        seenPaths,
        seenConcepts,
      });
      if (duplicate !== undefined) return duplicate;
    }
    loaded.push({
      number,
      conceptPath,
      run: found.run,
      concept: found.concept,
    });
  }
  if (multiple && !loaded.some((item) => item.concept.new === true))
    return {
      ok: false,
      causeCode: "DOMAIN_CONCEPT_UNREADABLE",
      message:
        'When planning 2 or 3 Concepts, at least one must try something new. Add "new": true to one Concept file, then run meme make plan again.',
    };
  return { ok: true, concepts: loaded };
}

export function planConceptFields(input: {
  readonly conceptPath: string;
  readonly concept: Concept;
  readonly composed: ResolvedMeme;
  readonly request: ImageRequest;
  readonly referenceViews: readonly PlannedReferenceView[];
  readonly archetypeArgs: readonly string[];
  readonly studio: ImageStudioPort;
  readonly imageStudio: ImageRunStudio;
  readonly offLimits: OffLimitsAnswer;
  readonly askedBy: string | null;
  readonly answerPicture: AnswerPicture | null;
  readonly defaultArchetype: string | null;
}) {
  const {
    conceptPath,
    concept,
    composed,
    request,
    referenceViews,
    archetypeArgs,
    studio,
    imageStudio,
    offLimits,
    askedBy,
    answerPicture,
    defaultArchetype,
  } = input;
  const fingerprint = planSha256Of(request, imageStudio, {
    archetypes: composed.settings.archetypes,
    packs: composed.settings.packs,
    items: composed.items,
    joke: concept.joke,
    answers: answerPicture === null ? null : storedMemeAnswerOf(answerPicture),
  });
  const newField = concept.new === true ? { new: true as const } : {};
  const defaultArchetypeField =
    defaultArchetype === null ? {} : { defaultArchetype };
  const answerField =
    answerPicture === null
      ? {}
      : {
          answers: {
            with: answerPicture.with,
            original: answerPicture.original,
            originalSha256: answerPicture.originalSha256,
          },
        };
  const run = request.run.text;
  const askedByArgs = askedBy === null ? [] : ["--asked-by", askedBy];
  if (
    studio.capabilities.kind === "hand-in" &&
    imageStudio.kind === "hand-in"
  ) {
    const path = handedInPathFor(studio.capabilities.folder, request.run);
    const yesCommand = [
      "meme",
      "make",
      "--concept",
      conceptPath,
      ...archetypeArgs,
      "--run",
      run,
      "--yes",
      fingerprint,
      "--made-with",
      imageStudio.madeWith,
      "--source-type",
      imageStudio.digitalSourceType,
      ...askedByArgs,
    ];
    return {
      ...memePlanFields({
        run,
        concept,
        composed,
        referenceViews,
        fingerprint,
        yesCommand,
      }),
      ...answerField,
      ...newField,
      ...defaultArchetypeField,
      path,
      madeWith: imageStudio.madeWith,
      digitalSourceType: imageStudio.digitalSourceType,
      cost: null,
      offLimits,
    };
  }
  if (studio.capabilities.kind !== "draw")
    throw new Error("Mismatched image Studio.");
  const usCents = studio.capabilities.estimateUsCents[request.size];
  const yesCommand = [
    "meme",
    "make",
    "--concept",
    conceptPath,
    ...archetypeArgs,
    "--run",
    run,
    "--yes",
    fingerprint,
    ...askedByArgs,
  ];
  return {
    ...memePlanFields({
      run,
      concept,
      composed,
      referenceViews,
      fingerprint,
      yesCommand,
    }),
    ...answerField,
    ...newField,
    ...defaultArchetypeField,
    request: requestJson(request),
    cost: { kind: "estimate" as const, usCents },
    offLimits,
  };
}

function multiOffLimitsNotice(entries: readonly MemePlanEntry[]): string {
  const first = entries[0];
  if (first === undefined) return "";
  if (
    first.offLimits.status === "not-set" &&
    entries.every((entry) => entry.offLimits.status === "not-set")
  )
    return offLimitsMessageFor(first.offLimits);
  if (
    first.offLimits.status === "no-match" &&
    entries.every((entry) => entry.offLimits.status === "no-match")
  )
    return offLimitsMessageFor(first.offLimits);
  const parts: string[] = [];
  const firstNotChecked = entries.find(
    (entry) => entry.offLimits.status === "not-checked",
  );
  if (
    firstNotChecked !== undefined &&
    firstNotChecked.offLimits.status === "not-checked"
  ) {
    parts.push(
      ` Off-limits list was not checked (${firstNotChecked.offLimits.reason}); repair ${firstNotChecked.offLimits.path}.`,
    );
  }
  for (const entry of entries) {
    if (entry.offLimits.status === "match") {
      parts.push(offLimitsMessageFor(entry.offLimits, entry.number));
    } else if (
      entry.offLimits.status === "not-checked" &&
      entry.offLimits.fields.length > 0
    ) {
      parts.push(
        ` Warning: choice ${String(entry.number)} touches a subject on a Pack off-limits list (in ${entry.offLimits.fields.join(", ")}); you decide whether to pick it.`,
      );
    }
  }
  return parts.join("");
}

export function planConceptsMessage(input: {
  readonly entries: readonly MemePlanEntry[];
  readonly studio: ImageStudioPort;
  readonly styleNotice: string;
  readonly lensNotice: string;
}): string {
  const { entries, studio, styleNotice, lensNotice } = input;
  const offLimitsNotice = multiOffLimitsNotice(entries);
  if (studio.capabilities.kind === "hand-in") {
    const listed = entries
      .map(
        (entry) =>
          `${String(entry.number)}. ${JSON.stringify(entry.caption)}${entry.isNew ? " [new]" : ""} (no cost)`,
      )
      .join("; ");
    return `Plan: ${String(entries.length)} choices (handed-in, no cost): ${listed}.${styleNotice}${lensNotice}${offLimitsNotice} Pick one by running that choice's yesCommand; nothing is made or sent before that.`;
  }
  const listed = entries
    .map(
      (entry) =>
        `${String(entry.number)}. ${JSON.stringify(entry.caption)}${entry.isNew ? " [new]" : ""} (estimated cost: ${String(entry.usCents ?? 0)} US cents)`,
    )
    .join("; ");
  return `Plan: ${String(entries.length)} choices (${studio.capabilities.studio}): ${listed}.${styleNotice}${lensNotice}${offLimitsNotice} Pick one by running that choice's yesCommand; nothing is made or sent before that, and only the picked one is asked for.`;
}
