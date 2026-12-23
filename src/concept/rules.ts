import type { RunKey } from "../artifact/rules.ts";
import { sha256Of } from "../keep/rules.ts";
import { fieldOf, unknownFieldOf } from "../settings/rules.ts";
import type { Parsed, Refused } from "../settings/rules.ts";

const imageSizes = ["1024x1024", "1024x1536", "1536x1024"] as const;

export type ImageSize = (typeof imageSizes)[number];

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
};

export type RequestContent = {
  readonly caption: string;
  readonly prompt: string;
  readonly size: ImageSize;
  readonly quality: "medium";
};

export type ImageRequest = { readonly run: RunKey } & RequestContent;

export const runLabel = "^[a-z0-9][a-z0-9-]{0,31}$";

const textLimit = 2000;
const madeWithLimit = 80;
const sentFields = ["caption", "prompt", "size", "quality"];
const conceptFields = ["caption", "scene", "size", "why"];
const studioRunFields = ["kind", "studio"];
const handInRunFields = ["kind", "madeWith", "digitalSourceType"];

function hasControlCharacter(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (
      code <= 0x1f ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x2028 ||
      code === 0x2029
    )
      return true;
  }
  return false;
}

function refuse(cause: string): Refused {
  return {
    ok: false,
    cause: `The Concept ${cause}`,
    repair: `Write the Concept as one JSON object with only these fields: "caption" and "scene" (what the picture shows), each text of 1 to ${String(textLimit)} characters, and "size", one of ${imageSizes.join(", ")}. It may also hold "why", text of the same length that says why it is funny and is never sent.`,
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
  if (
    typeof raw !== "string" ||
    raw.trim() === "" ||
    raw.length > madeWithLimit ||
    hasControlCharacter(raw)
  )
    return {
      ok: false,
      cause:
        "--made-with must be 1 to 80 characters on one line with no control characters",
      repair:
        'Pass --made-with with a short one-line description of what made the picture, such as "a drawing app".',
    };
  return { ok: true, value: raw };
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
  return { ok: true, value: { caption, scene, size, why } };
}

export function requestFor(run: RunKey, concept: Concept): ImageRequest {
  return {
    run,
    caption: concept.caption,
    prompt: concept.scene,
    size: concept.size,
    quality: "medium",
  };
}

export function requestJson(request: ImageRequest) {
  const { run, caption, prompt, size, quality } = request;
  return { run: run.text, caption, prompt, size, quality } satisfies Record<
    keyof ImageRequest,
    unknown
  >;
}

export function planSha256Of(
  request: ImageRequest,
  imageStudio: ImageRunStudio,
): string {
  return sha256Of(
    new TextEncoder().encode(
      JSON.stringify({ ...requestJson(request), imageStudio }),
    ),
  );
}

export function parseRequestContent(raw: unknown): RequestContent | undefined {
  const caption = wordsIn(fieldOf(raw, "caption"));
  const prompt = wordsIn(fieldOf(raw, "prompt"));
  const size = sizeOf(fieldOf(raw, "size"));
  return caption &&
    prompt &&
    size &&
    fieldOf(raw, "quality") === "medium" &&
    unknownFieldOf(raw, sentFields) === undefined
    ? { caption, prompt, size, quality: "medium" }
    : undefined;
}
