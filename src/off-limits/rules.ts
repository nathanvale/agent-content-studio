import type { Concept } from "../concept/rules.ts";
import { hasJokeWords, jokeWordsOf } from "../joke/rules.ts";
import { plainTextOf } from "../lens/rules.ts";

const offLimitsMaxEntries = 200;
const offLimitsTextLimit = 100;

type OffLimitsField =
  | "caption"
  | "scene"
  | "why"
  | "joke.claims"
  | "joke.shows"
  | "joke.benign"
  | "joke.wordplay.phrase"
  | "joke.wordplay.obvious"
  | "joke.wordplay.surprise";

export type OffLimitsState =
  | { readonly kind: "set"; readonly subjects: readonly [string, ...string[]] }
  | { readonly kind: "not-set" }
  | {
      readonly kind: "not-checked";
      readonly path: string;
      readonly reason: string;
    };

export type OffLimitsAnswer =
  | {
      readonly status: "match";
      readonly fields: readonly [OffLimitsField, ...OffLimitsField[]];
    }
  | { readonly status: "no-match" }
  | { readonly status: "not-set" }
  | {
      readonly status: "not-checked";
      readonly path: string;
      readonly reason: string;
      readonly fields: readonly OffLimitsField[];
    };

export type OffLimitsBriefState =
  | { readonly status: "set" }
  | { readonly status: "not-set" }
  | {
      readonly status: "not-readable";
      readonly path: string;
      readonly reason: string;
    };

const userListReason = `the off-limits Setting must be a list of 1 to ${String(offLimitsMaxEntries)} one-line subjects of 1 to ${String(offLimitsTextLimit)} characters, each with a letter or number`;

function parseSubjectList(
  raw: unknown,
): readonly [string, ...string[]] | undefined {
  if (
    !Array.isArray(raw) ||
    raw.length === 0 ||
    raw.length > offLimitsMaxEntries
  )
    return undefined;
  const subjects: string[] = [];
  for (const entry of raw) {
    const text = plainTextOf(entry, offLimitsTextLimit);
    if (text === undefined || jokeWordsOf(text).length === 0) return undefined;
    subjects.push(text);
  }
  const [first, ...rest] = subjects;
  return first === undefined ? undefined : [first, ...rest];
}

export function parsePackOffLimits(
  raw: unknown,
  pack: string,
):
  | { readonly ok: true; readonly value: readonly [string, ...string[]] }
  | { readonly ok: false; readonly cause: string; readonly repair: string } {
  const parsed = parseSubjectList(raw);
  if (parsed === undefined)
    return {
      ok: false,
      cause: `Pack ${pack} off-limits must be a list of 1 to ${String(offLimitsMaxEntries)} one-line subjects of 1 to ${String(offLimitsTextLimit)} characters, each with a letter or number`,
      repair: `Give off-limits in Pack ${pack} 1 to ${String(offLimitsMaxEntries)} one-line strings of 1 to ${String(offLimitsTextLimit)} characters, each with a letter or number.`,
    };
  return { ok: true, value: parsed };
}

export function parseStateOffLimits(
  raw: unknown,
  path: string,
): OffLimitsState {
  if (raw === undefined) return { kind: "not-set" };
  const parsed = parseSubjectList(raw);
  return parsed === undefined
    ? { kind: "not-checked", path, reason: userListReason }
    : { kind: "set", subjects: parsed };
}

function conceptTextFields(
  concept: Concept,
): readonly (readonly [OffLimitsField, string])[] {
  const fields: (readonly [OffLimitsField, string])[] = [
    ["caption", concept.caption],
    ["scene", concept.scene],
  ];
  if (concept.why !== null) fields.push(["why", concept.why]);
  if (concept.joke !== null) {
    fields.push(
      ["joke.claims", concept.joke.claims],
      ["joke.shows", concept.joke.shows],
      ["joke.benign", concept.joke.benign],
    );
    if (concept.joke.wordplay !== null) {
      fields.push(
        ["joke.wordplay.phrase", concept.joke.wordplay.phrase],
        ["joke.wordplay.obvious", concept.joke.wordplay.obvious],
        ["joke.wordplay.surprise", concept.joke.wordplay.surprise],
      );
    }
  }
  return fields;
}

function matchedFieldsFor(
  concept: Concept,
  subjects: readonly string[],
): readonly OffLimitsField[] {
  if (subjects.length === 0) return [];
  const subjectWords = subjects
    .map(jokeWordsOf)
    .filter((words) => words.length > 0);
  if (subjectWords.length === 0) return [];
  const matched: OffLimitsField[] = [];
  for (const [field, text] of conceptTextFields(concept)) {
    const words = jokeWordsOf(text);
    if (subjectWords.some((phrase) => hasJokeWords(words, phrase)))
      matched.push(field);
  }
  return matched;
}

export function checkConceptOffLimits(
  concept: Concept,
  userState: OffLimitsState,
  packSubjects: readonly string[],
): OffLimitsAnswer {
  if (userState.kind === "not-checked")
    return {
      status: "not-checked",
      path: userState.path,
      reason: userState.reason,
      fields: matchedFieldsFor(concept, packSubjects),
    };
  const combined =
    userState.kind === "set"
      ? [...userState.subjects, ...packSubjects]
      : packSubjects;
  if (combined.length === 0) return { status: "not-set" };
  const matched = matchedFieldsFor(concept, combined);
  const [first, ...rest] = matched;
  return first === undefined
    ? { status: "no-match" }
    : { status: "match", fields: [first, ...rest] };
}

export function briefOffLimitsOf(
  userState: OffLimitsState,
  packSubjects: readonly string[],
): OffLimitsBriefState {
  if (userState.kind === "not-checked")
    return {
      status: "not-readable",
      path: userState.path,
      reason: userState.reason,
    };
  return userState.kind === "set" || packSubjects.length > 0
    ? { status: "set" }
    : { status: "not-set" };
}

export function offLimitsMessageFor(
  answer: OffLimitsAnswer,
  choiceNumber?: number,
): string {
  const who =
    choiceNumber === undefined
      ? "this Concept"
      : `choice ${String(choiceNumber)}`;
  switch (answer.status) {
    case "not-set":
      return " No off-limits list is set, so nothing was checked against one.";
    case "no-match":
      return " No subject on the off-limits list was found.";
    case "match":
      return ` Warning: ${who} touches a subject on the off-limits list (in ${answer.fields.join(", ")}); you decide whether to pick it.`;
    case "not-checked": {
      const notChecked = ` Off-limits list was not checked (${answer.reason}); repair ${answer.path}.`;
      return answer.fields.length === 0
        ? notChecked
        : `${notChecked} Warning: ${who} touches a subject on a Pack off-limits list (in ${answer.fields.join(", ")}); you decide whether to pick it.`;
    }
    default: {
      const unhandled: never = answer;
      return unhandled;
    }
  }
}
