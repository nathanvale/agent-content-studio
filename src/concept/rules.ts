import type { RunKey } from "../artifact/rules.ts";
import { sha256Of } from "../keep/rules.ts";
import { fieldOf, unknownFieldOf } from "../settings/rules.ts";
import type { Parsed, Refused } from "../settings/rules.ts";

const imageSizes = ["1024x1024", "1024x1536", "1536x1024"] as const;

export type ImageSize = (typeof imageSizes)[number];

export type Concept = {
  readonly caption: string;
  readonly picture: string;
  readonly size: ImageSize;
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
const sentFields = ["caption", "prompt", "size", "quality"];
const conceptFields = ["caption", "picture", "size", "why"];

function refuse(cause: string): Refused {
  return {
    ok: false,
    cause: `The Concept ${cause}`,
    repair: `Write the Concept as one JSON object with only these fields: "caption" and "picture", each text of 1 to ${String(textLimit)} characters, and "size", one of ${imageSizes.join(", ")}. It may also hold "why", text of the same length that says why it is funny and is never sent.`,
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

export function parseConcept(raw: unknown): Parsed<Concept> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return refuse("is not one JSON object");
  if (unknownFieldOf(raw, conceptFields) !== undefined)
    return refuse("has a field this release does not know");
  const caption = wordsIn(fieldOf(raw, "caption"));
  if (caption === undefined) return refuse("has no usable caption");
  const picture = wordsIn(fieldOf(raw, "picture"));
  if (picture === undefined)
    return refuse("does not say what the picture shows");
  const size = sizeOf(fieldOf(raw, "size"));
  if (size === undefined) return refuse("has no size this release can ask for");
  const why = fieldOf(raw, "why");
  if (why !== undefined && wordsIn(why) === undefined)
    return refuse("has no usable words for why it is funny");
  return { ok: true, value: { caption, picture, size } };
}

export function requestFor(run: RunKey, concept: Concept): ImageRequest {
  return {
    run,
    caption: concept.caption,
    prompt: concept.picture,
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

export function requestSha256Of(request: ImageRequest): string {
  return sha256Of(
    new TextEncoder().encode(JSON.stringify(requestJson(request))),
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
