import { sha256Of } from "../keep/rules.ts";
import { fieldOf } from "../pack/rules.ts";
import {
  parsePictureBytes,
  pictureByteLimit,
} from "../shared/picture-bytes.ts";
import { parseStrictJson } from "../shared/strict-text.ts";
import {
  categoriesOf,
  costUsCentsFrom,
  studioCostUsCents,
  studioNameOf,
  studioRequestKeyOf,
  type AnswerCounts,
  type ResultOutcome,
} from "./rules.ts";

const picturePixelLimit = 4_000_000;

const spendingLimitCodes = new Set([
  "credit_balance_exhausted",
  "organization_spend_limit_exceeded",
  "project_spend_limit_exceeded",
  "api_key_spend_limit_exceeded",
  "organization_usage_limit_exceeded",
]);

type AnswerResult = {
  readonly openAiRequestId: string | null;
  readonly model: string | null;
  readonly outcome: ResultOutcome;
  readonly pictureBytes: Uint8Array | null;
};

function nonNegativeIntOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

function parseJsonBytes(bytes: Uint8Array): unknown {
  const parsed = parseStrictJson(bytes);
  return parsed.kind === "ok" ? parsed.value : undefined;
}

function parseApiUsage(raw: unknown): AnswerCounts | null {
  const usage = fieldOf(raw, "usage");
  const details = fieldOf(usage, "input_tokens_details");
  const input = nonNegativeIntOf(fieldOf(usage, "input_tokens"));
  const textInput = nonNegativeIntOf(fieldOf(details, "text_tokens"));
  const imageInput = nonNegativeIntOf(fieldOf(details, "image_tokens"));
  const output = nonNegativeIntOf(fieldOf(usage, "output_tokens"));
  const total = nonNegativeIntOf(fieldOf(usage, "total_tokens"));
  if (
    input === undefined ||
    textInput === undefined ||
    imageInput === undefined ||
    output === undefined ||
    total === undefined
  )
    return null;
  return { input, textInput, imageInput, output, total };
}

function pngDimensions(
  bytes: Uint8Array,
): { readonly width: number; readonly height: number } | undefined {
  if (bytes.length < 24) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset + 16, 8);
  return { width: view.getUint32(0, false), height: view.getUint32(4, false) };
}

function decodeUsablePicture(raw: unknown): Uint8Array | null {
  const data = fieldOf(raw, "data");
  if (!Array.isArray(data) || data.length === 0) return null;
  const b64 = fieldOf(data[0], "b64_json");
  if (typeof b64 !== "string" || b64.length === 0) return null;
  const decoded = new Uint8Array(Buffer.from(b64, "base64"));
  if (decoded.length === 0 || decoded.length > pictureByteLimit) return null;
  const checked = parsePictureBytes(decoded);
  if (!checked.ok) return null;
  const dims = pngDimensions(checked.value);
  if (dims === undefined || dims.width * dims.height > picturePixelLimit)
    return null;
  return checked.value;
}

function classifyOkAnswer(
  body: unknown,
  truncated: boolean,
): {
  readonly model: string | null;
  readonly outcome: ResultOutcome;
  readonly pictureBytes: Uint8Array | null;
} {
  const model = studioNameOf(fieldOf(body, "model"));
  const tokens = parseApiUsage(body);
  const picture = truncated ? null : decodeUsablePicture(body);
  if (picture === null)
    return {
      model,
      outcome: {
        kind: "failed",
        causeCode: "picture-unusable",
        message: "The image Studio returned an unusable picture.",
        paid: tokens !== null ? "yes" : "unknown",
        costUsCents: tokens !== null ? costUsCentsFrom(tokens) : null,
      },
      pictureBytes: null,
    };
  return {
    model,
    outcome: {
      kind: "done",
      pictureSha256: sha256Of(picture),
      costUsCents:
        tokens !== null ? costUsCentsFrom(tokens) : studioCostUsCents,
      costFrom: tokens !== null ? "usage" : "estimate",
      tokens,
    },
    pictureBytes: picture,
  };
}

function classifyBlockedOrRefused(body: unknown): ResultOutcome {
  const error = fieldOf(body, "error");
  if (fieldOf(error, "code") === "moderation_blocked") {
    const details = fieldOf(error, "moderation_details");
    const rawStage = fieldOf(details, "moderation_stage");
    const stage =
      rawStage === "input" || rawStage === "output" ? rawStage : null;
    return {
      kind: "blocked",
      stage,
      categories: categoriesOf(fieldOf(details, "categories")),
    };
  }
  return {
    kind: "failed",
    causeCode: "request-refused",
    message: "The image Studio refused the request.",
    paid: "no",
    costUsCents: null,
  };
}

function classifyRateOrSpending(body: unknown): ResultOutcome {
  const error = fieldOf(body, "error");
  const code = fieldOf(error, "code");
  const type = fieldOf(error, "type");
  const isSpending =
    (typeof code === "string" && spendingLimitCodes.has(code)) ||
    type === "insufficient_quota";
  return isSpending
    ? {
        kind: "failed",
        causeCode: "spending-limit",
        message: "The image Studio spending limit was reached.",
        paid: "no",
        costUsCents: null,
      }
    : {
        kind: "failed",
        causeCode: "rate-limited",
        message: "The image Studio rate limit was reached.",
        paid: "no",
        costUsCents: null,
      };
}

function classifyErrorStatus(status: number, body: unknown): ResultOutcome {
  if (status === 400) return classifyBlockedOrRefused(body);
  if (status === 429) return classifyRateOrSpending(body);
  if (status === 401 || status === 403)
    return {
      kind: "failed",
      causeCode: "key-refused",
      message: "The image Studio refused the API key.",
      paid: "no",
      costUsCents: null,
    };
  if (status >= 400 && status < 500)
    return {
      kind: "failed",
      causeCode: "request-refused",
      message: "The image Studio refused the request.",
      paid: "no",
      costUsCents: null,
    };
  if (status >= 500 && status < 600)
    return {
      kind: "failed",
      causeCode: "server-error",
      message: "The image Studio returned a server error.",
      paid: "unknown",
      costUsCents: null,
    };
  return {
    kind: "failed",
    causeCode: "answer-unknown",
    message: "The image Studio returned an unexpected status.",
    paid: "unknown",
    costUsCents: null,
  };
}

export function resultFromAnswer(input: {
  readonly status: number;
  readonly requestIdHeader: string | null;
  readonly bodyBytes: Uint8Array;
  readonly truncated: boolean;
}): AnswerResult {
  const openAiRequestId = studioRequestKeyOf(input.requestIdHeader);
  const body = parseJsonBytes(input.bodyBytes);
  if (input.status === 200) {
    const ok = classifyOkAnswer(body, input.truncated);
    return { openAiRequestId, ...ok };
  }
  return {
    openAiRequestId,
    model: null,
    outcome: classifyErrorStatus(input.status, body),
    pictureBytes: null,
  };
}

export function unknownOutcomeFor(
  reason: "connection-lost" | "no-answer" | "stopped",
): Extract<ResultOutcome, { readonly kind: "in-doubt" }> {
  switch (reason) {
    case "connection-lost":
      return {
        kind: "in-doubt",
        causeCode: "connection-lost",
        message: "The connection to the image Studio was lost.",
        paid: "unknown",
      };
    case "no-answer":
      return {
        kind: "in-doubt",
        causeCode: "no-answer",
        message: "The image Studio did not answer before the program limit.",
        paid: "unknown",
      };
    case "stopped":
      return {
        kind: "in-doubt",
        causeCode: "stopped",
        message: "The picture program was stopped after sending the request.",
        paid: "unknown",
      };
    default: {
      const unhandled: never = reason;
      return unhandled;
    }
  }
}
