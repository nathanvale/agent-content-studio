import {
  fieldOf,
  lensTextLimit,
  plainTextOf,
  refusedValueOf,
  unknownFieldOf,
} from "../lens/rules.ts";
import type { ComposedLenses } from "../lens/rules.ts";

const jokeTargets = ["situation", "both", "sender", "recipient"] as const;

type JokeTarget = (typeof jokeTargets)[number];

type JokeWordplay = {
  readonly phrase: string;
  readonly obvious: string;
  readonly surprise: string;
};

export type Joke = {
  readonly claims: string;
  readonly shows: string;
  readonly target: readonly [JokeTarget, ...JokeTarget[]];
  readonly benign: string;
  readonly wordplay: JokeWordplay | null;
};

type JokeRefused = {
  readonly ok: false;
  readonly cause: string;
  readonly repair: string;
};

type JokeParsed<T> = { readonly ok: true; readonly value: T } | JokeRefused;

const jokeFields = ["claims", "shows", "target", "benign", "wordplay"];
const wordplayFields = ["phrase", "obvious", "surprise"];
const wordCharacter = /[\p{L}\p{N}]/u;
const apostrophePattern =
  /['\u2018\u2019\u201b\u02bc\u02bb\u02b9\u2032\u00b4\u0060]/g;
const formatPattern = /\p{Cf}/gu;
const separatorPattern = /[\p{P}\p{S}]/gu;

function refuse(cause: string, repair: string): JokeRefused {
  return { ok: false, cause, repair };
}

function parseJokeLine(raw: unknown, field: string): JokeParsed<string> {
  const text = plainTextOf(raw, lensTextLimit);
  return text === undefined
    ? refuse(
        `The Concept joke.${field} must be 1 to ${String(lensTextLimit)} characters on one line with no control characters`,
        `Rewrite joke.${field} as one line of 1 to ${String(lensTextLimit)} characters.`,
      )
    : { ok: true, value: text };
}

function parseJokeTarget(
  raw: unknown,
): JokeParsed<readonly [JokeTarget, ...JokeTarget[]]> {
  if (!Array.isArray(raw) || raw.length === 0)
    return refuse(
      "The Concept joke.target must be a non-empty list",
      `Set joke.target to a non-empty list without repeats from ${jokeTargets.join(", ")}, never recipient alone.`,
    );
  const targets: JokeTarget[] = [];
  for (const entry of raw) {
    const matched = jokeTargets.find((allowed) => allowed === entry);
    if (matched === undefined)
      return refuse(
        `The Concept joke.target holds unknown value ${refusedValueOf(entry)}`,
        `Use only ${jokeTargets.join(", ")} in joke.target.`,
      );
    if (targets.includes(matched))
      return refuse(
        `The Concept joke.target repeats ${refusedValueOf(matched)}`,
        "List each target once in joke.target.",
      );
    targets.push(matched);
  }
  const [first, ...rest] = targets;
  if (first === undefined)
    return refuse(
      "The Concept joke.target must be a non-empty list",
      `Set joke.target to a non-empty list from ${jokeTargets.join(", ")}.`,
    );
  if (rest.length === 0 && first === "recipient")
    return refuse(
      "The Concept joke.target cannot be recipient alone",
      "Laugh with both people or the situation; add another target or change joke.target.",
    );
  return { ok: true, value: [first, ...rest] };
}

function parseWordplay(raw: unknown): JokeParsed<JokeWordplay> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return refuse(
      "The Concept joke.wordplay is not an object",
      'Give joke.wordplay "phrase", "obvious" and "surprise".',
    );
  const unknown = unknownFieldOf(raw, wordplayFields);
  if (unknown !== undefined)
    return refuse(
      `The Concept joke.wordplay has unknown field ${refusedValueOf(unknown)}`,
      `Keep only ${wordplayFields.join(", ")} in joke.wordplay.`,
    );
  const phrase = parseJokeLine(fieldOf(raw, "phrase"), "wordplay.phrase");
  if (!phrase.ok) return phrase;
  const obvious = parseJokeLine(fieldOf(raw, "obvious"), "wordplay.obvious");
  if (!obvious.ok) return obvious;
  const surprise = parseJokeLine(fieldOf(raw, "surprise"), "wordplay.surprise");
  if (!surprise.ok) return surprise;
  return {
    ok: true,
    value: {
      phrase: phrase.value,
      obvious: obvious.value,
      surprise: surprise.value,
    },
  };
}

export function parseJoke(raw: unknown): JokeParsed<Joke | null> {
  if (raw === undefined) return { ok: true, value: null };
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return refuse(
      "The Concept joke field is not an object",
      'Write "joke" as an object with "claims", "shows", "target", "benign" and optional "wordplay".',
    );
  const unknown = unknownFieldOf(raw, jokeFields);
  if (unknown !== undefined)
    return refuse(
      `The Concept joke has unknown field ${refusedValueOf(unknown)}`,
      `Keep only ${jokeFields.join(", ")} in joke.`,
    );
  const claims = parseJokeLine(fieldOf(raw, "claims"), "claims");
  if (!claims.ok) return claims;
  const shows = parseJokeLine(fieldOf(raw, "shows"), "shows");
  if (!shows.ok) return shows;
  const target = parseJokeTarget(fieldOf(raw, "target"));
  if (!target.ok) return target;
  const benign = parseJokeLine(fieldOf(raw, "benign"), "benign");
  if (!benign.ok) return benign;
  const rawWordplay = fieldOf(raw, "wordplay");
  let wordplay: JokeWordplay | null = null;
  if (rawWordplay !== undefined) {
    const parsed = parseWordplay(rawWordplay);
    if (!parsed.ok) return parsed;
    wordplay = parsed.value;
  }
  return {
    ok: true,
    value: {
      claims: claims.value,
      shows: shows.value,
      target: target.value,
      benign: benign.value,
      wordplay,
    },
  };
}

function countCaptionWords(caption: string): number {
  const trimmed = caption.trim();
  if (trimmed === "") return 0;
  return trimmed.split(/\s+/).filter((token) => wordCharacter.test(token))
    .length;
}

export function jokeWordsOf(text: string): readonly string[] {
  const cleaned = text
    .replace(apostrophePattern, "")
    .normalize("NFKC")
    .replace(apostrophePattern, "")
    .replace(formatPattern, "")
    .toLowerCase()
    .replace(separatorPattern, " ")
    .trim();
  return cleaned === ""
    ? []
    : cleaned.split(/\s+/).filter((token) => wordCharacter.test(token));
}

export function hasJokeWords(
  captionWords: readonly string[],
  phraseWords: readonly string[],
): boolean {
  if (phraseWords.length === 0 || phraseWords.length > captionWords.length)
    return false;
  const lastStart = captionWords.length - phraseWords.length;
  for (let start = 0; start <= lastStart; start += 1) {
    let matched = true;
    for (let offset = 0; offset < phraseWords.length; offset += 1) {
      if (captionWords[start + offset] !== phraseWords[offset]) {
        matched = false;
        break;
      }
    }
    if (matched) return true;
  }
  return false;
}

export function jokeBriefFields(hasTrick: boolean): readonly {
  readonly field: string;
  readonly required: boolean;
  readonly limits: string;
  readonly meaning: string;
}[] {
  const lineLimit = `1 to ${String(lensTextLimit)} characters on one line`;
  return [
    {
      field: "joke",
      required: true,
      limits: hasTrick
        ? "object with claims, shows, target, benign and wordplay"
        : "object with claims, shows, target and benign (no wordplay)",
      meaning: "The structured joke parts checked before any picture is made.",
    },
    {
      field: "joke.claims",
      required: true,
      limits: lineLimit,
      meaning: "What the words claim.",
    },
    {
      field: "joke.shows",
      required: true,
      limits: lineLimit,
      meaning: "What the picture shows instead.",
    },
    {
      field: "joke.target",
      required: true,
      limits: `non-empty list without repeats from ${jokeTargets.join(", ")}; never recipient alone`,
      meaning: "Who or what the joke is about.",
    },
    {
      field: "joke.benign",
      required: true,
      limits: lineLimit,
      meaning: "What is slightly wrong, and why it is still kind.",
    },
    {
      field: "joke.wordplay",
      required: hasTrick,
      limits: hasTrick
        ? `object with phrase (exact whole words in order in the caption), obvious and surprise, each ${lineLimit}`
        : "refused when no trick Lens is picked",
      meaning: "The pun phrase and its obvious and surprise meanings.",
    },
  ];
}

export function checkCaptionsWithLenses(
  captions: readonly string[],
  joke: Joke | null,
  lenses: ComposedLenses,
): JokeParsed<true> {
  const { delivery, trick } = lenses;
  if (delivery === null) return { ok: true, value: true };
  if (joke === null)
    return refuse(
      `The Concept has no joke note, and ${delivery.pack} requires one`,
      'Add a "joke" object with "claims", "shows", "target" and "benign" (plus "wordplay" when a trick Lens is picked).',
    );
  if (trick !== null && joke.wordplay === null)
    return refuse(
      `The Concept joke has no wordplay, and ${trick.pack} requires one`,
      'Add "wordplay" with "phrase", "obvious" and "surprise" to the Concept joke.',
    );
  if (trick === null && joke.wordplay !== null)
    return refuse(
      "The Concept joke holds wordplay, and no trick Lens was picked",
      'Remove "wordplay" from the Concept joke, or add an Archetype with a trick Lens.',
    );
  for (const caption of captions) {
    const words = countCaptionWords(caption);
    if (words > delivery.lens.wordLimit)
      return refuse(
        `The caption has ${String(words)} words, over the ${String(delivery.lens.wordLimit)} word limit of ${delivery.pack}`,
        `Shorten the caption to at most ${String(delivery.lens.wordLimit)} words.`,
      );
  }
  if (trick !== null && joke.wordplay !== null) {
    const phraseWords = jokeWordsOf(joke.wordplay.phrase);
    if (phraseWords.length === 0)
      return refuse(
        `The wordplay phrase ${JSON.stringify(joke.wordplay.phrase)} has no words left after normalisation`,
        "Set joke.wordplay.phrase to whole words copied from the caption.",
      );
    const matched = captions.some((caption) =>
      hasJokeWords(jokeWordsOf(caption), phraseWords),
    );
    if (!matched)
      return refuse(
        `The wordplay phrase ${JSON.stringify(joke.wordplay.phrase)} was not found as whole words in order in the caption`,
        "Copy the exact phrase from the caption into joke.wordplay.phrase.",
      );
  }
  return { ok: true, value: true };
}
