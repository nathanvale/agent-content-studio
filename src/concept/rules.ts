import type { RunKey } from "../artifact/rules.ts";
import { sha256Of } from "../keep/rules.ts";
import { fieldOf } from "../settings/rules.ts";
import type { Parsed, Refused } from "../settings/rules.ts";

const pictureSizes = ["1024x1024", "1024x1536", "1536x1024"] as const;

export type ConceptSize = (typeof pictureSizes)[number];

export type Concept = {
  readonly caption: string;
  readonly picture: string;
  readonly size: ConceptSize;
};

export type RequestContent = {
  readonly caption: string;
  readonly prompt: string;
  readonly size: ConceptSize;
  readonly quality: "medium";
};

export type ConceptRequest = { readonly run: RunKey } & RequestContent;

export const runLabel = "^[a-z0-9][a-z0-9-]{0,31}$";

const textLimit = 2000;
const conceptFields = ["caption", "picture", "size", "why"];

function refuse(cause: string): Refused {
  return {
    ok: false,
    cause: `The Concept ${cause}`,
    repair: `Write the Concept as one JSON object with only these fields: "caption" and "picture", each text of 1 to ${String(textLimit)} characters, and "size", one of ${pictureSizes.join(", ")}. It may also hold "why", text of the same length that says why it is funny and is never sent.`,
  };
}

function wordsIn(value: unknown): string | undefined {
  return typeof value === "string" &&
    value.trim() !== "" &&
    value.length <= textLimit
    ? value
    : undefined;
}

function sizeOf(value: unknown): ConceptSize | undefined {
  return pictureSizes.find((size) => size === value);
}

export function parseConcept(raw: unknown): Parsed<Concept> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return refuse("is not one JSON object");
  if (Object.keys(raw).some((field) => !conceptFields.includes(field)))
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

export function requestFor(run: RunKey, concept: Concept): ConceptRequest {
  return {
    run,
    caption: concept.caption,
    prompt: concept.picture,
    size: concept.size,
    quality: "medium",
  };
}

export function requestJson(request: ConceptRequest) {
  const { run, caption, prompt, size, quality } = request;
  return { run: run.text, caption, prompt, size, quality };
}

export function requestSha256Of(request: ConceptRequest): string {
  return sha256Of(
    new TextEncoder().encode(JSON.stringify(requestJson(request))),
  );
}

export function parseRequestContent(raw: unknown): RequestContent | undefined {
  const caption = wordsIn(fieldOf(raw, "caption"));
  const prompt = wordsIn(fieldOf(raw, "prompt"));
  const size = sizeOf(fieldOf(raw, "size"));
  return caption && prompt && size && fieldOf(raw, "quality") === "medium"
    ? { caption, prompt, size, quality: "medium" }
    : undefined;
}
