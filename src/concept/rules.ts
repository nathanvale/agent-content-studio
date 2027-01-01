import type { RunKey } from "../artifact/rules.ts";
import { parseMemeAnswer } from "./answer/rules.ts";
import type { MemeAnswer, StoredMemeAnswer } from "./answer/rules.ts";
import { parseJoke } from "../joke/rules.ts";
import type { Joke } from "../joke/rules.ts";
import { sha256Of } from "../keep/rules.ts";
import { parseConceptName } from "../keep/readable/rules.ts";
import { refusedValueOf } from "../lens/rules.ts";
import {
  fieldOf,
  itemTextLimit,
  styleRulesLimit,
  memeItemLists,
  packNameOf,
  plainTextOf,
  sha256TextOf,
  unknownFieldOf,
} from "../pack/rules.ts";
import type { MemeItemList, Parsed, Refused } from "../pack/rules.ts";
import type { ArchetypeRecord, PackRecord } from "../settings/rules.ts";

const imageSizes = ["1024x1024", "1024x1536", "1536x1024"] as const;

export type ImageSize = (typeof imageSizes)[number];

const referenceRoles = ["style", "character", "prop", "place"] as const;
export type ReferenceRole = (typeof referenceRoles)[number];

export type ImageReference = {
  readonly role: ReferenceRole;
  readonly sha256: string;
  readonly bytes: Uint8Array;
};

export type StoredReference = {
  readonly role: ReferenceRole;
  readonly sha256: string;
};

export type MemeItem = {
  readonly list: MemeItemList;
  readonly key: string;
  readonly looksLike: string;
};

export type ResolvedStyle = {
  readonly rules: string;
  readonly imageSha256: string;
};

type ConceptItems = {
  readonly characters: readonly string[];
  readonly props: readonly string[];
  readonly places: readonly string[];
};

const emptyConceptItems: ConceptItems = {
  characters: [],
  props: [],
  places: [],
};

export const imageSourceTypes = [
  "trainedAlgorithmicMedia",
  "compositeWithTrainedAlgorithmicMedia",
  "compositeSynthetic",
  "composite",
  "digitalCreation",
  "humanEdits",
  "digitalCapture",
] as const;

export type ImageSourceType = (typeof imageSourceTypes)[number];

export type ImageRunStudio =
  | { readonly kind: "studio"; readonly studio: string }
  | {
      readonly kind: "hand-in";
      readonly madeWith: string;
      readonly digitalSourceType: ImageSourceType;
    };

export type Concept = {
  readonly caption: string;
  readonly scene: string;
  readonly size: ImageSize;
  readonly name?: string;
  readonly why: string | null;
  readonly joke: Joke | null;
  readonly answers: MemeAnswer | null;
  readonly items: ConceptItems;
  readonly new?: true;
};

export type RequestContent = {
  readonly caption: string;
  readonly prompt: string;
  readonly size: ImageSize;
  readonly quality: "medium";
  readonly references: readonly StoredReference[];
};

export type ImageRequest = {
  readonly run: RunKey;
  readonly caption: string;
  readonly prompt: string;
  readonly size: ImageSize;
  readonly quality: "medium";
  readonly references: readonly ImageReference[];
};

export const runLabel = "^[a-z0-9][a-z0-9-]{0,31}$";

export const textLimit = 2000;
const madeWithLimit = 80;
const sentFields = ["caption", "prompt", "size", "quality", "references"];
const conceptFields = [
  "caption",
  "scene",
  "size",
  "name",
  "why",
  "joke",
  "answers",
  "items",
  "new",
];
const itemListFields: readonly string[] = [...memeItemLists];
const storedReferenceFields = ["role", "sha256"];
const resolvedStyleFields = ["rules", "imageSha256"];
const usedItemFields = ["list", "key", "looksLike"];
const studioRunFields = ["kind", "studio"];
const handInRunFields = ["kind", "madeWith", "digitalSourceType"];

function refuse(cause: string): Refused {
  return {
    ok: false,
    cause: `The Concept ${cause}`,
    repair: `Write the Concept as one JSON object with only these fields: "caption" and "scene" (what the picture shows), each text of 1 to ${String(textLimit)} characters, and "size", one of ${imageSizes.join(", ")}. It may also hold "why" (text of the same length that is never sent), "items" (an object with optional "characters", "props" and "places" lists of Merge keys) and "joke" (a Lens needs it).`,
  };
}

function wordsIn(value: unknown): string | undefined {
  return typeof value === "string" &&
    value.trim() !== "" &&
    value.length <= textLimit
    ? value
    : undefined;
}

function sizeOf(value: unknown): ImageSize | undefined {
  return imageSizes.find((size) => size === value);
}

export function imageSourceTypeOf(value: unknown): ImageSourceType | undefined {
  return imageSourceTypes.find((code) => code === value);
}

export function parseMadeFrom(raw: unknown): Parsed<string> {
  const text = plainTextOf(raw, madeWithLimit);
  if (text === undefined)
    return {
      ok: false,
      cause:
        "--made-with must be 1 to 80 characters on one line with no control characters",
      repair:
        'Pass --made-with with a short one-line description of what made the picture, such as "a drawing app".',
    };
  return { ok: true, value: text };
}

export function parseImageRunStudio(raw: unknown): ImageRunStudio | undefined {
  const kind = fieldOf(raw, "kind");
  if (kind === "studio") {
    const studio = fieldOf(raw, "studio");
    return typeof studio === "string" &&
      studio.trim() !== "" &&
      unknownFieldOf(raw, studioRunFields) === undefined
      ? { kind: "studio", studio }
      : undefined;
  }
  if (kind === "hand-in") {
    const madeWith = parseMadeFrom(fieldOf(raw, "madeWith"));
    const digitalSourceType = imageSourceTypeOf(
      fieldOf(raw, "digitalSourceType"),
    );
    return madeWith.ok &&
      digitalSourceType !== undefined &&
      unknownFieldOf(raw, handInRunFields) === undefined
      ? { kind: "hand-in", madeWith: madeWith.value, digitalSourceType }
      : undefined;
  }
  return undefined;
}

export function imageRunStudioChanged(
  left: ImageRunStudio,
  right: ImageRunStudio,
): boolean {
  if (left.kind === "studio" && right.kind === "studio")
    return left.studio !== right.studio;
  if (left.kind === "hand-in" && right.kind === "hand-in")
    return (
      left.madeWith !== right.madeWith ||
      left.digitalSourceType !== right.digitalSourceType
    );
  return true;
}

function parseConceptText(
  value: unknown,
  field: "caption" | "scene" | "why",
): Parsed<string> {
  if (typeof value !== "string" || value.trim() === "")
    return refuse(
      field === "why"
        ? "has no usable words for why it is funny"
        : `has no usable ${field}`,
    );
  if (value.length > textLimit)
    return refuse(
      `has a ${field} of ${String(value.length)} characters, over the ${String(textLimit)} character limit`,
    );
  return { ok: true, value };
}

function parseItemKeys(
  raw: unknown,
  list: MemeItemList,
): Parsed<readonly string[]> {
  if (raw === undefined) return { ok: true, value: [] };
  if (!Array.isArray(raw))
    return refuse(`has an items.${list} field that is not a list`);
  const keys: string[] = [];
  for (const entry of raw) {
    const key = packNameOf(entry);
    if (key === undefined)
      return refuse(
        `has an invalid Merge key ${refusedValueOf(entry)} in items.${list}`,
      );
    keys.push(key);
  }
  return { ok: true, value: [...new Set(keys)].toSorted() };
}

function parseConceptItems(raw: unknown): Parsed<ConceptItems> {
  if (raw === undefined) return { ok: true, value: emptyConceptItems };
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return refuse("has an items field that is not an object");
  if (unknownFieldOf(raw, itemListFields) !== undefined)
    return refuse("has an unknown list in items");
  const characters = parseItemKeys(fieldOf(raw, "characters"), "characters");
  if (!characters.ok) return characters;
  const props = parseItemKeys(fieldOf(raw, "props"), "props");
  if (!props.ok) return props;
  const places = parseItemKeys(fieldOf(raw, "places"), "places");
  if (!places.ok) return places;
  return {
    ok: true,
    value: {
      characters: characters.value,
      props: props.value,
      places: places.value,
    },
  };
}

function parseOptionalWhy(raw: unknown): Parsed<string | null> {
  if (raw === undefined) return { ok: true, value: null };
  return parseConceptText(raw, "why");
}

function parseOptionalNew(raw: unknown): Parsed<true | undefined> {
  if (raw === undefined) return { ok: true, value: undefined };
  return raw === true
    ? { ok: true, value: true }
    : refuse('has a "new" field that is not true (omit it or set it to true)');
}

function parseConceptExtras(raw: unknown): Parsed<{
  readonly name?: string;
  readonly why: string | null;
  readonly joke: Joke | null;
  readonly answers: MemeAnswer | null;
  readonly items: ConceptItems;
  readonly new?: true;
}> {
  const why = parseOptionalWhy(fieldOf(raw, "why"));
  if (!why.ok) return why;
  const joke = parseJoke(fieldOf(raw, "joke"));
  if (!joke.ok) return joke;
  const answers = parseMemeAnswer(fieldOf(raw, "answers"));
  if (!answers.ok) return answers;
  if (
    answers.value !== null &&
    answers.value.with === "topper" &&
    why.value === null
  )
    return {
      ok: false,
      cause: "The Concept topper has no why field",
      repair: 'Add a "why" field with one line on why it beats the original.',
    };
  const items = parseConceptItems(fieldOf(raw, "items"));
  if (!items.ok) return items;
  const name = parseConceptName(fieldOf(raw, "name"));
  if (!name.ok) return name;
  const isNew = parseOptionalNew(fieldOf(raw, "new"));
  if (!isNew.ok) return isNew;
  return {
    ok: true,
    value: {
      ...(name.value === undefined ? {} : { name: name.value }),
      why: why.value,
      joke: joke.value,
      answers: answers.value,
      items: items.value,
      ...(isNew.value === true ? { new: true as const } : {}),
    },
  };
}

export function parseConcept(raw: unknown): Parsed<Concept> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return refuse("is not one JSON object");
  if (unknownFieldOf(raw, conceptFields) !== undefined)
    return refuse("has a field this release does not know");
  const caption = parseConceptText(fieldOf(raw, "caption"), "caption");
  if (!caption.ok) return caption;
  const scene = parseConceptText(fieldOf(raw, "scene"), "scene");
  if (!scene.ok) return scene;
  const size = sizeOf(fieldOf(raw, "size"));
  if (size === undefined) return refuse("has no size this release can ask for");
  const extras = parseConceptExtras(raw);
  if (!extras.ok) return extras;
  return {
    ok: true,
    value: {
      caption: caption.value,
      scene: scene.value,
      size,
      ...extras.value,
    },
  };
}

export function requestFor(
  run: RunKey,
  concept: Concept,
  finishedPrompt: string,
  references: readonly ImageReference[],
): ImageRequest {
  return {
    run,
    caption: concept.caption,
    prompt: finishedPrompt,
    size: concept.size,
    quality: "medium",
    references,
  };
}

export function storedReferencesOf(
  references: readonly ImageReference[],
): readonly StoredReference[] {
  return references.map(({ role, sha256 }) => ({ role, sha256 }));
}

export function requestJson(request: ImageRequest) {
  const { run, caption, prompt, size, quality, references } = request;
  return {
    run: run.text,
    caption,
    prompt,
    size,
    quality,
    references: storedReferencesOf(references),
  } satisfies Record<keyof ImageRequest, unknown>;
}

type PlanDetails = {
  readonly archetypes: readonly ArchetypeRecord[];
  readonly packs: readonly PackRecord[];
  readonly items: readonly MemeItem[];
  readonly joke?: Joke | null;
  readonly answers?: StoredMemeAnswer | null;
};

export function planTextOf(
  request: ImageRequest,
  imageStudio: ImageRunStudio,
  details: PlanDetails,
): string {
  return JSON.stringify({
    ...requestJson(request),
    imageStudio,
    archetypes: details.archetypes,
    packs: details.packs,
    items: details.items,
    ...(details.joke !== undefined && details.joke !== null
      ? { joke: details.joke }
      : {}),
    ...(details.answers !== undefined && details.answers !== null
      ? { answers: details.answers }
      : {}),
  });
}

export function planSha256Of(
  request: ImageRequest,
  imageStudio: ImageRunStudio,
  details: PlanDetails,
): string {
  return sha256Of(
    new TextEncoder().encode(planTextOf(request, imageStudio, details)),
  );
}

function parseStoredReference(raw: unknown): StoredReference | undefined {
  const role = referenceRoles.find((entry) => entry === fieldOf(raw, "role"));
  const sha256 = sha256TextOf(fieldOf(raw, "sha256"));
  if (
    role === undefined ||
    sha256 === undefined ||
    unknownFieldOf(raw, storedReferenceFields) !== undefined
  )
    return undefined;
  return { role, sha256 };
}

export function parseStoredReferences(
  raw: unknown,
): readonly StoredReference[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const parsed = raw.map(parseStoredReference);
  return parsed.includes(undefined)
    ? undefined
    : parsed.filter((entry) => entry !== undefined);
}

export function parseResolvedStyle(
  raw: unknown,
): ResolvedStyle | null | undefined {
  if (raw === null) return null;
  const rules = plainTextOf(fieldOf(raw, "rules"), styleRulesLimit);
  const imageSha256 = sha256TextOf(fieldOf(raw, "imageSha256"));
  if (
    rules === undefined ||
    imageSha256 === undefined ||
    unknownFieldOf(raw, resolvedStyleFields) !== undefined
  )
    return undefined;
  return { rules, imageSha256 };
}

function parseMemeItem(raw: unknown): MemeItem | undefined {
  const list = memeItemLists.find((entry) => entry === fieldOf(raw, "list"));
  const key = packNameOf(fieldOf(raw, "key"));
  const looksLike = plainTextOf(fieldOf(raw, "looksLike"), itemTextLimit);
  if (
    list === undefined ||
    key === undefined ||
    looksLike === undefined ||
    unknownFieldOf(raw, usedItemFields) !== undefined
  )
    return undefined;
  return { list, key, looksLike };
}

export function parseMemeItems(raw: unknown): readonly MemeItem[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const parsed = raw.map(parseMemeItem);
  return parsed.includes(undefined)
    ? undefined
    : parsed.filter((entry) => entry !== undefined);
}

export function parseRequestContent(raw: unknown): RequestContent | undefined {
  const caption = wordsIn(fieldOf(raw, "caption"));
  const prompt = wordsIn(fieldOf(raw, "prompt"));
  const size = sizeOf(fieldOf(raw, "size"));
  const rawReferences = fieldOf(raw, "references");
  const references =
    rawReferences === undefined ? [] : parseStoredReferences(rawReferences);
  return caption &&
    prompt &&
    size &&
    references !== undefined &&
    fieldOf(raw, "quality") === "medium" &&
    unknownFieldOf(raw, sentFields) === undefined
    ? { caption, prompt, size, quality: "medium", references }
    : undefined;
}
