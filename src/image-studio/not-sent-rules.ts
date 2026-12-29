import type { RunKey } from "../artifact/rules.ts";
import { fieldOf, sha256TextOf, unknownFieldOf } from "../pack/rules.ts";
import { referenceLimit, runKeyOf } from "./rules.ts";

const notSentCauseCodes = [
  "key-unusable",
  "request-unusable",
  "yes-unusable",
  "too-old",
  "reference-unusable",
  "stopped-before-sending",
  "lock-lost",
] as const;

export type NotSentCauseCode = (typeof notSentCauseCodes)[number];

type NotSentRecord = {
  readonly version: 1;
  readonly run: RunKey;
  readonly requestSha256: string;
  readonly goodUntilMilliseconds: number;
  readonly causeCode: NotSentCauseCode;
  readonly reference: number | null;
};

const notSentFields = [
  "version",
  "run",
  "requestSha256",
  "goodUntilMilliseconds",
  "causeCode",
  "reference",
];

function parseReferenceIndex(
  raw: unknown,
  causeCode: NotSentCauseCode,
): number | null | undefined {
  if (causeCode !== "reference-unusable")
    return raw === null ? null : undefined;
  return typeof raw === "number" &&
    Number.isSafeInteger(raw) &&
    raw >= 1 &&
    raw <= referenceLimit
    ? raw
    : undefined;
}

export function parseNotSentRecord(raw: unknown): NotSentRecord | undefined {
  if (
    unknownFieldOf(raw, notSentFields) !== undefined ||
    fieldOf(raw, "version") !== 1
  )
    return undefined;
  const run = runKeyOf(fieldOf(raw, "run"));
  const requestSha256 = sha256TextOf(fieldOf(raw, "requestSha256"));
  const goodUntilMilliseconds = fieldOf(raw, "goodUntilMilliseconds");
  const causeCode = notSentCauseCodes.find(
    (entry) => entry === fieldOf(raw, "causeCode"),
  );
  if (
    run === undefined ||
    requestSha256 === undefined ||
    typeof goodUntilMilliseconds !== "number" ||
    !Number.isSafeInteger(goodUntilMilliseconds) ||
    goodUntilMilliseconds < 0 ||
    causeCode === undefined
  )
    return undefined;
  const reference = parseReferenceIndex(fieldOf(raw, "reference"), causeCode);
  if (reference === undefined) return undefined;
  return {
    version: 1,
    run,
    requestSha256,
    goodUntilMilliseconds,
    causeCode,
    reference,
  };
}

export function notSentRecordJson(
  record: NotSentRecord,
): Record<string, unknown> {
  return {
    version: record.version,
    run: record.run.text,
    requestSha256: record.requestSha256,
    goodUntilMilliseconds: record.goodUntilMilliseconds,
    causeCode: record.causeCode,
    reference: record.reference,
  };
}

export function refusalFromNotSent(record: NotSentRecord): {
  readonly cause: string;
  readonly repair: string;
} {
  switch (record.causeCode) {
    case "key-unusable":
      return {
        cause: "The OpenAI API key is missing or unusable.",
        repair:
          "Store a valid single-line OpenAI API key in your Credentials, then run the same command again.",
      };
    case "request-unusable":
      return {
        cause:
          "The staged request file is missing or does not match what was asked for.",
        repair: "Run the same command again to stage the request cleanly.",
      };
    case "yes-unusable":
      return {
        cause: "The staged yes file is missing or does not match the request.",
        repair: "Run meme make plan again and give the new yes.",
      };
    case "too-old":
      return {
        cause:
          "The staged request is too old to send, or this computer's clock was changed.",
        repair:
          "Check that the clock is right, then run the same command again.",
      };
    case "reference-unusable": {
      const place = String(record.reference ?? 1);
      return {
        cause: `Reference picture ${place} could not be read or cleaned.`,
        repair: `Check reference picture ${place} (PNG, JPEG or WebP, at most 10 MiB and 40 million pixels), then run the same command again.`,
      };
    }
    case "stopped-before-sending":
      return {
        cause: "The picture program was stopped before sending the request.",
        repair:
          "Run the same command again when you are ready to draw the picture.",
      };
    case "lock-lost":
      return {
        cause:
          "The picture program lock was lost or replaced before sending the request.",
        repair:
          "Check that nothing is modifying the pictures folder, then run the same command again.",
      };
    default: {
      const unhandled: never = record.causeCode;
      return unhandled;
    }
  }
}
