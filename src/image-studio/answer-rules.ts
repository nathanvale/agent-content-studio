import { sha256Of } from "../keep/rules.ts";
import { fieldOf } from "../pack/rules.ts";
import {
  parsePictureBytes,
  pictureByteLimit,
} from "../shared/picture-bytes.ts";
import { parseStrictJson } from "../shared/strict-text.ts";
import {
  answerRequestKeyOf,
  categoriesOf,
  costUsCentsFrom,
  modelNameOf,
  studioCostUsCents,
  type ResultOutcome,
  type UsageCounts,
} from "./rules.ts";

const picturePixelLimit = 4_000_000;
const pngSignature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const ihdrType = [0x49, 0x48, 0x44, 0x52] as const;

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
  readonly unusableBytes: Uint8Array | null;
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

function parseApiUsage(raw: unknown): UsageCounts | null {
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

function pngHeaderDimensions(
  bytes: Uint8Array,
): { readonly width: number; readonly height: number } | undefined {
  if (bytes.length < 24) return undefined;
  for (let index = 0; index < pngSignature.length; index += 1)
    if (bytes[index] !== pngSignature[index]) return undefined;
  for (let index = 0; index < ihdrType.length; index += 1)
    if (bytes[12 + index] !== ihdrType[index]) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset + 16, 8);
  return { width: view.getUint32(0, false), height: view.getUint32(4, false) };
}

function answerFileOf(raw: unknown): Uint8Array | null {
  const data = fieldOf(raw, "data");
  if (!Array.isArray(data) || data.length === 0) return null;
  const b64 = fieldOf(data[0], "b64_json");
  if (typeof b64 !== "string" || b64.length === 0) return null;
  const decoded = new Uint8Array(Buffer.from(b64, "base64"));
  return decoded.length === 0 ? null : decoded;
}

function usablePictureOf(
  decoded: Uint8Array | null,
  parsePicture: typeof parsePictureBytes,
): Uint8Array | null {
  if (decoded === null || decoded.length > pictureByteLimit) return null;
  const dims = pngHeaderDimensions(decoded);
  if (
    dims === undefined ||
    dims.width === 0 ||
    dims.height === 0 ||
    dims.width * dims.height > picturePixelLimit
  )
    return null;
  const checked = parsePicture(decoded);
  if (!checked.ok) return null;
  return checked.value;
}

function classifyOkAnswer(
  body: unknown,
  truncated: boolean,
  parsePicture: typeof parsePictureBytes,
): {
  readonly model: string | null;
  readonly outcome: ResultOutcome;
  readonly pictureBytes: Uint8Array | null;
  readonly unusableBytes: Uint8Array | null;
} {
  const model = modelNameOf(fieldOf(body, "model"));
  const tokens = parseApiUsage(body);
  const decoded = truncated ? null : answerFileOf(body);
  const picture = usablePictureOf(decoded, parsePicture);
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
      unusableBytes: decoded,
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
    unusableBytes: null,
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
  readonly parsePicture?: typeof parsePictureBytes;
}): AnswerResult {
  const openAiRequestId = answerRequestKeyOf(input.requestIdHeader);
  const body = parseJsonBytes(input.bodyBytes);
  if (input.status === 200) {
    const ok = classifyOkAnswer(
      body,
      input.truncated,
      input.parsePicture ?? parsePictureBytes,
    );
    return { openAiRequestId, ...ok };
  }
  return {
    openAiRequestId,
    model: null,
    outcome: classifyErrorStatus(input.status, body),
    pictureBytes: null,
    unusableBytes: null,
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
