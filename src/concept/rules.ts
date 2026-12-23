import type { RunKey } from "../artifact/rules.ts";
import { sha256Of } from "../keep/rules.ts";
import {
  fieldOf,
  memeItemLists,
  packNameOf,
  plainTextOf,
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
  readonly why: string | null;
  readonly items: ConceptItems;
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

const textLimit = 2000;
const madeWithLimit = 80;
const sha256Pattern = /^[0-9a-f]{64}$/;
const sentFields = ["caption", "prompt", "size", "quality", "references"];
const conceptFields = ["caption", "scene", "size", "why", "items"];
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
    repair: `Write the Concept as one JSON object with only these fields: "caption" and "scene" (what the picture shows), each text of 1 to ${String(textLimit)} characters, and "size", one of ${imageSizes.join(", ")}. It may also hold "why" (text of the same length that is never sent) and "items" (an object with optional "characters", "props" and "places" lists of Merge keys).`,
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

function parseItemKeys(raw: unknown): readonly string[] | undefined {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return undefined;
  const keys: string[] = [];
  for (const entry of raw) {
    const key = packNameOf(entry);
    if (key === undefined) return undefined;
    keys.push(key);
  }
  return [...new Set(keys)].toSorted();
}

function parseConceptItems(raw: unknown): Parsed<ConceptItems> {
  if (raw === undefined) return { ok: true, value: emptyConceptItems };
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return refuse("has an items field that is not an object");
  if (unknownFieldOf(raw, itemListFields) !== undefined)
    return refuse("has an unknown list in items");
  const characters = parseItemKeys(fieldOf(raw, "characters"));
  const props = parseItemKeys(fieldOf(raw, "props"));
  const places = parseItemKeys(fieldOf(raw, "places"));
  if (characters === undefined || props === undefined || places === undefined)
    return refuse("has an invalid Merge key in items");
  return { ok: true, value: { characters, props, places } };
}

export function parseConcept(raw: unknown): Parsed<Concept> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return refuse("is not one JSON object");
  if (unknownFieldOf(raw, conceptFields) !== undefined)
    return refuse("has a field this release does not know");
  const caption = wordsIn(fieldOf(raw, "caption"));
  if (caption === undefined) return refuse("has no usable caption");
  const scene = wordsIn(fieldOf(raw, "scene"));
  if (scene === undefined) return refuse("has no usable scene");
  const size = sizeOf(fieldOf(raw, "size"));
  if (size === undefined) return refuse("has no size this release can ask for");
  const rawWhy = fieldOf(raw, "why");
  const why = rawWhy === undefined ? null : wordsIn(rawWhy);
  if (why === undefined)
    return refuse("has no usable words for why it is funny");
  const items = parseConceptItems(fieldOf(raw, "items"));
  if (!items.ok) return items;
  return { ok: true, value: { caption, scene, size, why, items: items.value } };
}

export function requestFor(
  run: RunKey,
  concept: Concept,
  finishedPrompt: string = concept.scene,
  references: readonly ImageReference[] = [],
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
};

export function planSha256Of(
  request: ImageRequest,
  imageStudio: ImageRunStudio,
  details: PlanDetails,
): string {
  return sha256Of(
    new TextEncoder().encode(
      JSON.stringify({
        ...requestJson(request),
        imageStudio,
        archetypes: details.archetypes,
        packs: details.packs,
        items: details.items,
      }),
    ),
  );
}

function parseStoredReference(raw: unknown): StoredReference | undefined {
  const role = referenceRoles.find((entry) => entry === fieldOf(raw, "role"));
  const sha256 = fieldOf(raw, "sha256");
  if (
    role === undefined ||
    typeof sha256 !== "string" ||
    !sha256Pattern.test(sha256) ||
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
  const rules = plainTextOf(fieldOf(raw, "rules"), 500);
  const imageSha256 = fieldOf(raw, "imageSha256");
  if (
    rules === undefined ||
    typeof imageSha256 !== "string" ||
    !sha256Pattern.test(imageSha256) ||
    unknownFieldOf(raw, resolvedStyleFields) !== undefined
  )
    return undefined;
  return { rules, imageSha256 };
}

function parseMemeItem(raw: unknown): MemeItem | undefined {
  const list = memeItemLists.find((entry) => entry === fieldOf(raw, "list"));
  const key = packNameOf(fieldOf(raw, "key"));
  const looksLike = plainTextOf(fieldOf(raw, "looksLike"), 200);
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
