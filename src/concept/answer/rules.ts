import {
  fieldOf,
  plainTextOf,
  refusedValueOf,
  unknownFieldOf,
} from "../../lens/rules.ts";
import { sha256TextOf } from "../../pack/rules.ts";
import type { Parsed, Refused } from "../../pack/rules.ts";

const answerKinds = ["cover", "topper"] as const;

type AnswerWith = (typeof answerKinds)[number];

export type MemeAnswer = {
  readonly with: AnswerWith;
  readonly original: string;
};

export type StoredMemeAnswer = {
  readonly with: AnswerWith;
  readonly originalSha256: string;
};

const originalNameLimit = 255;
const answerFields = ["with", "original"];
const storedAnswerFields = ["with", "originalSha256"];

function refuse(cause: string, repair: string): Refused {
  return { ok: false, cause, repair };
}

function answerWithOf(value: unknown): AnswerWith | undefined {
  return answerKinds.find((entry) => entry === value);
}

function parseAnswerFileName(raw: unknown): Parsed<string> {
  const name = plainTextOf(raw, originalNameLimit);
  if (
    name === undefined ||
    name.includes("/") ||
    name.includes("\\") ||
    name === "." ||
    name === ".."
  )
    return refuse(
      `The Concept answers.original ${refusedValueOf(raw ?? null)} must be a plain file name of 1 to ${String(originalNameLimit)} characters on one line with no path or control characters`,
      'Set answers.original to the plain file name of a picture in the same folder as the Concept file, with no "/", "\\", ".", ".." or control characters.',
    );
  return { ok: true, value: name };
}

export function parseMemeAnswer(raw: unknown): Parsed<MemeAnswer | null> {
  if (raw === undefined) return { ok: true, value: null };
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return refuse(
      "The Concept answers field is not an object",
      'Write "answers" as an object with "with" ("cover" or "topper") and "original" (the plain file name of the picture).',
    );
  const unknown = unknownFieldOf(raw, answerFields);
  if (unknown !== undefined)
    return refuse(
      `The Concept answers has unknown field ${refusedValueOf(unknown)}`,
      'Keep only "with" and "original" in answers.',
    );
  const answerWith = answerWithOf(fieldOf(raw, "with"));
  if (answerWith === undefined)
    return refuse(
      `The Concept answers.with ${refusedValueOf(fieldOf(raw, "with") ?? null)} must be "cover" or "topper"`,
      'Set answers.with to "cover" or "topper".',
    );
  const original = parseAnswerFileName(fieldOf(raw, "original"));
  if (!original.ok) return original;
  return { ok: true, value: { with: answerWith, original: original.value } };
}

export function parseStoredMemeAnswer(
  raw: unknown,
): StoredMemeAnswer | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return undefined;
  if (unknownFieldOf(raw, storedAnswerFields) !== undefined) return undefined;
  const answerWith = answerWithOf(fieldOf(raw, "with"));
  const originalSha256 = sha256TextOf(fieldOf(raw, "originalSha256"));
  return answerWith !== undefined && originalSha256 !== undefined
    ? { with: answerWith, originalSha256 }
    : undefined;
}
