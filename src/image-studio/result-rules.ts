import { fieldOf, sha256TextOf, unknownFieldOf } from "../pack/rules.ts";
import {
  referenceLimit,
  runKeyOf,
  studioNameOf,
  studioRequestKeyOf,
  type AnswerCounts,
  type ResultOutcome,
  type ResultRecord,
} from "./rules.ts";

const resultFields = [
  "version",
  "run",
  "requestSha256",
  "bodySha256",
  "promptSha256",
  "captionSha256",
  "referenceSha256s",
  "openAiRequestId",
  "model",
  "outcome",
];
const doneOutcomeFields = [
  "kind",
  "pictureSha256",
  "costUsCents",
  "costFrom",
  "tokens",
];
const tokenFields = ["input", "textInput", "imageInput", "output", "total"];
const blockedOutcomeFields = ["kind", "stage", "categories"];
const failedOutcomeFields = [
  "kind",
  "causeCode",
  "message",
  "paid",
  "costUsCents",
];
const inDoubtOutcomeFields = ["kind", "causeCode", "message", "paid"];
const categoryPattern = /^[a-z][a-z/-]{0,39}$/;

function nonNegativeIntOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

function nonNegativeNumberOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

function parseTokens(raw: unknown): AnswerCounts | null | undefined {
  if (raw === null) return null;
  if (unknownFieldOf(raw, tokenFields) !== undefined) return undefined;
  const input = nonNegativeIntOf(fieldOf(raw, "input"));
  const textInput = nonNegativeIntOf(fieldOf(raw, "textInput"));
  const imageInput = nonNegativeIntOf(fieldOf(raw, "imageInput"));
  const output = nonNegativeIntOf(fieldOf(raw, "output"));
  const total = nonNegativeIntOf(fieldOf(raw, "total"));
  if (
    input === undefined ||
    textInput === undefined ||
    imageInput === undefined ||
    output === undefined ||
    total === undefined
  )
    return undefined;
  return { input, textInput, imageInput, output, total };
}

function parseDoneOutcome(raw: unknown): ResultOutcome | undefined {
  if (unknownFieldOf(raw, doneOutcomeFields) !== undefined) return undefined;
  const pictureSha256 = sha256TextOf(fieldOf(raw, "pictureSha256"));
  const costUsCents = nonNegativeNumberOf(fieldOf(raw, "costUsCents"));
  const costFrom = fieldOf(raw, "costFrom");
  const tokens = parseTokens(fieldOf(raw, "tokens"));
  if (
    pictureSha256 === undefined ||
    costUsCents === undefined ||
    (costFrom !== "usage" && costFrom !== "estimate") ||
    tokens === undefined
  )
    return undefined;
  return { kind: "done", pictureSha256, costUsCents, costFrom, tokens };
}

function parseBlockedOutcome(raw: unknown): ResultOutcome | undefined {
  if (unknownFieldOf(raw, blockedOutcomeFields) !== undefined) return undefined;
  const stage = fieldOf(raw, "stage");
  const rawCategories = fieldOf(raw, "categories");
  if (
    (stage !== "input" && stage !== "output" && stage !== null) ||
    !Array.isArray(rawCategories) ||
    rawCategories.length > 10
  )
    return undefined;
  const categories: string[] = [];
  for (const item of rawCategories) {
    if (typeof item !== "string" || !categoryPattern.test(item))
      return undefined;
    categories.push(item);
  }
  return { kind: "blocked", stage, categories };
}

function parseFailedOutcome(raw: unknown): ResultOutcome | undefined {
  if (unknownFieldOf(raw, failedOutcomeFields) !== undefined) return undefined;
  const causeCode = fieldOf(raw, "causeCode");
  const message = fieldOf(raw, "message");
  const paid = fieldOf(raw, "paid");
  const rawCost = fieldOf(raw, "costUsCents");
  const costUsCents = rawCost === null ? null : nonNegativeNumberOf(rawCost);
  if (
    typeof causeCode !== "string" ||
    causeCode.trim() === "" ||
    typeof message !== "string" ||
    message.trim() === "" ||
    (paid !== "yes" && paid !== "no" && paid !== "unknown") ||
    costUsCents === undefined
  )
    return undefined;
  return { kind: "failed", causeCode, message, paid, costUsCents };
}

function parseInDoubtOutcome(raw: unknown): ResultOutcome | undefined {
  if (unknownFieldOf(raw, inDoubtOutcomeFields) !== undefined) return undefined;
  const causeCode = fieldOf(raw, "causeCode");
  const message = fieldOf(raw, "message");
  if (
    typeof causeCode !== "string" ||
    causeCode.trim() === "" ||
    typeof message !== "string" ||
    message.trim() === "" ||
    fieldOf(raw, "paid") !== "unknown"
  )
    return undefined;
  return { kind: "in-doubt", causeCode, message, paid: "unknown" };
}

function parseOutcome(raw: unknown): ResultOutcome | undefined {
  const kind = fieldOf(raw, "kind");
  if (kind === "done") return parseDoneOutcome(raw);
  if (kind === "blocked") return parseBlockedOutcome(raw);
  if (kind === "failed") return parseFailedOutcome(raw);
  if (kind === "in-doubt") return parseInDoubtOutcome(raw);
  return undefined;
}

function parseSha256List(raw: unknown): readonly string[] | undefined {
  if (!Array.isArray(raw) || raw.length > referenceLimit) return undefined;
  const parsed = raw.map(sha256TextOf);
  return parsed.includes(undefined)
    ? undefined
    : parsed.filter((entry) => entry !== undefined);
}

export function parseResultRecord(raw: unknown): ResultRecord | undefined {
  if (
    unknownFieldOf(raw, resultFields) !== undefined ||
    fieldOf(raw, "version") !== 1
  )
    return undefined;
  const run = runKeyOf(fieldOf(raw, "run"));
  const requestSha256 = sha256TextOf(fieldOf(raw, "requestSha256"));
  const bodySha256 = sha256TextOf(fieldOf(raw, "bodySha256"));
  const promptSha256 = sha256TextOf(fieldOf(raw, "promptSha256"));
  const captionSha256 = sha256TextOf(fieldOf(raw, "captionSha256"));
  const referenceSha256s = parseSha256List(fieldOf(raw, "referenceSha256s"));
  const rawId = fieldOf(raw, "openAiRequestId");
  const rawModel = fieldOf(raw, "model");
  const outcome = parseOutcome(fieldOf(raw, "outcome"));
  if (
    run === undefined ||
    requestSha256 === undefined ||
    bodySha256 === undefined ||
    promptSha256 === undefined ||
    captionSha256 === undefined ||
    referenceSha256s === undefined ||
    (rawId !== null &&
      (typeof rawId !== "string" || studioRequestKeyOf(rawId) === null)) ||
    (rawModel !== null &&
      (typeof rawModel !== "string" || studioNameOf(rawModel) === null)) ||
    outcome === undefined
  )
    return undefined;
  return {
    version: 1,
    run,
    requestSha256,
    bodySha256,
    promptSha256,
    captionSha256,
    referenceSha256s,
    openAiRequestId: rawId,
    model: rawModel,
    outcome,
  };
}

export function resultRecordJson(
  record: ResultRecord,
): Record<string, unknown> {
  return {
    version: record.version,
    run: record.run.text,
    requestSha256: record.requestSha256,
    bodySha256: record.bodySha256,
    promptSha256: record.promptSha256,
    captionSha256: record.captionSha256,
    referenceSha256s: record.referenceSha256s,
    openAiRequestId: record.openAiRequestId,
    model: record.model,
    outcome: record.outcome,
  };
}
