import { RunKey } from "../artifact/rules.ts";
import { readConcept } from "../catalogue/source.ts";
import { runLabel, requestFor, requestSha256Of } from "../concept/rules.ts";
import type { ImageRequest } from "../concept/rules.ts";
import type { CauseRefused } from "./preflight.ts";

const fileText = {
  kind: "string",
  minLength: 1,
  maxLength: 4096,
  choices: null,
  pattern: null,
} as const;

const runText = { ...fileText, maxLength: 64 } as const;

export const conceptFlag = {
  name: "--concept",
  aliases: [],
  summary:
    "The Concept file: JSON with a caption, a scene (what the picture shows), a size, and optionally why it is funny, which is kept and never sent.",
  required: true,
  repeatable: false,
  value: fileText,
} as const;

const memeRunFlag = {
  name: "--run",
  aliases: [],
  summary: "The Run key that meme make plan gave.",
  required: true,
  repeatable: false,
  value: runText,
} as const;

const yesFlag = {
  name: "--yes",
  aliases: [],
  summary:
    "Your yes: the fingerprint that meme make plan gave for this exact request.",
  required: true,
  repeatable: false,
  value: { ...fileText, maxLength: 64 },
} as const;

const askedByFlag = {
  name: "--asked-by",
  aliases: [],
  summary:
    "A short label for the person who asked, not the agent: 1 to 32 lower-case letters, digits or dashes (default me, or the label this Run already has). It is recorded, never sent to the Studio, and gives nobody access.",
  required: false,
  repeatable: false,
  value: { ...fileText, maxLength: 32, pattern: runLabel },
} as const;

export const memeMakeFlags = [
  conceptFlag,
  memeRunFlag,
  yesFlag,
  askedByFlag,
] as const;

export const runArgument = {
  name: "run",
  summary: "The Run key that meme make plan gave.",
  required: true,
  value: runText,
} as const;

type RequestFound =
  | {
      readonly ok: true;
      readonly request: ImageRequest;
      readonly requestSha256: string;
      readonly conceptBytes: Uint8Array;
    }
  | CauseRefused<"DOMAIN_RUN_KEY_INVALID" | "DOMAIN_CONCEPT_UNREADABLE">;

export function memeRunFrom(
  raw: string,
):
  | { readonly ok: true; readonly run: RunKey }
  | CauseRefused<"DOMAIN_RUN_KEY_INVALID"> {
  const run = RunKey.parse(raw);
  return run.ok
    ? { ok: true, run: run.value }
    : {
        ok: false,
        causeCode: "DOMAIN_RUN_KEY_INVALID",
        message: `${run.cause}. Use the Run key that meme make plan gave.`,
      };
}

export function requestFrom(
  rawRun: string,
  conceptPath: string,
  folder: string,
): RequestFound {
  const run = memeRunFrom(rawRun);
  if (!run.ok) return run;
  const read = readConcept(conceptPath, folder);
  if (!read.ok)
    return {
      ok: false,
      causeCode: "DOMAIN_CONCEPT_UNREADABLE",
      message: `${read.cause}. ${read.repair}`,
    };
  const request = requestFor(run.run, read.value.concept);
  return {
    ok: true,
    request,
    requestSha256: requestSha256Of(request),
    conceptBytes: read.value.bytes,
  };
}
