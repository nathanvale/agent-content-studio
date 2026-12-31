import { RunKey } from "../artifact/rules.ts";
import {
  parseRequestContent,
  textLimit,
  type ImageRequest,
  type ImageSize,
  type ReferenceRole,
  type RequestContent,
} from "../concept/rules.ts";
import { sha256Of } from "../keep/rules.ts";
import { fieldOf, sha256TextOf, unknownFieldOf } from "../pack/rules.ts";

const pictureProgramModel = "gpt-image-2.6-sunburst";
export const studioCostUsCents = 10;
export const referenceLimit = 4;
export const referenceByteLimit = 10 * 1024 * 1024;
export const answerByteLimit = 32 * 1024 * 1024;
const programLimitMaximum = 240_000;
const studioLimitMaximum = 2_147_483_647;
export const nextGoodForLimit = 600_000;

export const studioLimits = {
  programMilliseconds: 240_000,
  studioMilliseconds: 360_000,
} as const;

const editsAddress = "https://api.openai.com/v1/images/edits";
const generationsAddress = "https://api.openai.com/v1/images/generations";

const nextFields = [
  "version",
  "run",
  "requestSha256",
  "yesSha256",
  "deadlineMilliseconds",
  "goodUntilMilliseconds",
];
const requestFields = [
  "version",
  "run",
  "caption",
  "prompt",
  "size",
  "quality",
  "references",
];
const referenceFields = ["role", "sha256", "file"];

const imageSizes: readonly ImageSize[] = [
  "1024x1024",
  "1024x1536",
  "1536x1024",
];
const referenceRoles: readonly ReferenceRole[] = [
  "style",
  "character",
  "prop",
  "place",
];
const requestIdPattern = /^[A-Za-z0-9_-]{1,128}$/;
const modelPattern = /^[a-z0-9][a-z0-9.-]{0,63}$/;
const keyPattern = /^[!-~]{1,512}$/;
const categoryPattern = /^[a-z][a-z/-]{0,39}$/;

export type StudioLimits = {
  readonly programMilliseconds: number;
  readonly studioMilliseconds: number;
};

export type NextRecord = {
  readonly version: 2;
  readonly run: RunKey;
  readonly requestSha256: string;
  readonly yesSha256: string;
  readonly deadlineMilliseconds: number;
  readonly goodUntilMilliseconds: number;
};

type RequestReference = {
  readonly role: ReferenceRole;
  readonly sha256: string;
  readonly file: string;
};

export type RequestRecord = {
  readonly version: 1;
  readonly run: RunKey;
  readonly caption: string;
  readonly prompt: string;
  readonly size: ImageSize;
  readonly quality: "medium";
  readonly references: readonly RequestReference[];
};

export type UsageCounts = {
  readonly input: number;
  readonly textInput: number;
  readonly imageInput: number;
  readonly output: number;
  readonly total: number;
};

export type ResultOutcome =
  | {
      readonly kind: "done";
      readonly pictureSha256: string;
      readonly costUsCents: number;
      readonly costFrom: "usage" | "estimate";
      readonly tokens: UsageCounts | null;
    }
  | {
      readonly kind: "blocked";
      readonly stage: "input" | "output" | null;
      readonly categories: readonly string[];
    }
  | {
      readonly kind: "failed";
      readonly causeCode: string;
      readonly message: string;
      readonly paid: "yes" | "no" | "unknown";
      readonly costUsCents: number | null;
    }
  | {
      readonly kind: "in-doubt";
      readonly causeCode: string;
      readonly message: string;
      readonly paid: "unknown";
    };

export type ResultRecord = {
  readonly version: 1;
  readonly run: RunKey;
  readonly requestSha256: string;
  readonly bodySha256: string;
  readonly promptSha256: string;
  readonly captionSha256: string;
  readonly referenceSha256s: readonly string[];
  readonly openAiRequestId: string | null;
  readonly model: string | null;
  readonly outcome: ResultOutcome;
};

export type ProgramRequestSent = {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly bodyText: string;
  readonly bodySha256: string;
  readonly promptSha256: string;
  readonly captionSha256: string;
  readonly referenceSha256s: readonly string[];
};

function wordsIn(value: unknown): string | undefined {
  return typeof value === "string" &&
    value.trim() !== "" &&
    value.length <= textLimit
    ? value
    : undefined;
}

export function runKeyOf(value: unknown): RunKey | undefined {
  if (typeof value !== "string") return undefined;
  const parsed = RunKey.parse(value);
  return parsed.ok ? parsed.value : undefined;
}

export function answerRequestKeyOf(value: string | null): string | null {
  return value !== null && requestIdPattern.test(value) ? value : null;
}

export function modelNameOf(value: unknown): string | null {
  return typeof value === "string" && modelPattern.test(value) ? value : null;
}

export function credentialKeyOf(value: string | undefined): string | undefined {
  return value !== undefined && keyPattern.test(value) ? value : undefined;
}

export function categoriesOf(raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) return [];
  const kept: string[] = [];
  for (const item of raw) {
    if (typeof item === "string" && categoryPattern.test(item)) {
      kept.push(item);
      if (kept.length === 10) break;
    }
  }
  return kept;
}

export function checkStudioLimits(
  limits: StudioLimits,
):
  | { readonly ok: true }
  | { readonly ok: false; readonly cause: string; readonly repair: string } {
  const { programMilliseconds, studioMilliseconds } = limits;
  if (
    !Number.isSafeInteger(programMilliseconds) ||
    programMilliseconds < 1 ||
    programMilliseconds > programLimitMaximum
  )
    return {
      ok: false,
      cause: `The program limit (${String(programMilliseconds)} ms) must be between 1 and ${String(programLimitMaximum)} ms (studio limit is ${String(studioMilliseconds)} ms)`,
      repair: `Set programMilliseconds between 1 and ${String(programLimitMaximum)} ms and studioMilliseconds longer than it (at most ${String(studioLimitMaximum)} ms).`,
    };
  if (
    !Number.isSafeInteger(studioMilliseconds) ||
    studioMilliseconds <= programMilliseconds
  )
    return {
      ok: false,
      cause: `The studio limit (${String(studioMilliseconds)} ms) is not longer than the program limit (${String(programMilliseconds)} ms)`,
      repair: `Set studioMilliseconds longer than programMilliseconds and at most ${String(studioLimitMaximum)} ms so the program stops first.`,
    };
  if (studioMilliseconds > studioLimitMaximum)
    return {
      ok: false,
      cause: `The studio limit (${String(studioMilliseconds)} ms) exceeds ${String(studioLimitMaximum)} ms (program limit is ${String(programMilliseconds)} ms)`,
      repair: `Set studioMilliseconds between ${String(programMilliseconds + 1)} and ${String(studioLimitMaximum)} ms so the timer works and the program stops first.`,
    };
  return { ok: true };
}

export function nextGoodAt(
  goodUntilMilliseconds: number,
  nowMilliseconds: number,
): boolean {
  if (!Number.isFinite(nowMilliseconds)) return false;
  if (nowMilliseconds >= goodUntilMilliseconds) return false;
  return goodUntilMilliseconds - nowMilliseconds <= nextGoodForLimit;
}

export function parseNextRecord(raw: unknown): NextRecord | undefined {
  if (unknownFieldOf(raw, nextFields) !== undefined) return undefined;
  if (fieldOf(raw, "version") !== 2) return undefined;
  const run = runKeyOf(fieldOf(raw, "run"));
  const requestSha256 = sha256TextOf(fieldOf(raw, "requestSha256"));
  const yesSha256 = sha256TextOf(fieldOf(raw, "yesSha256"));
  const deadlineMilliseconds = fieldOf(raw, "deadlineMilliseconds");
  const goodUntilMilliseconds = fieldOf(raw, "goodUntilMilliseconds");
  if (
    run === undefined ||
    requestSha256 === undefined ||
    yesSha256 === undefined ||
    typeof deadlineMilliseconds !== "number" ||
    !Number.isSafeInteger(deadlineMilliseconds) ||
    deadlineMilliseconds < 1 ||
    deadlineMilliseconds > programLimitMaximum ||
    typeof goodUntilMilliseconds !== "number" ||
    !Number.isSafeInteger(goodUntilMilliseconds) ||
    goodUntilMilliseconds < 0
  )
    return undefined;
  return {
    version: 2,
    run,
    requestSha256,
    yesSha256,
    deadlineMilliseconds,
    goodUntilMilliseconds,
  };
}

export function nextRecordJson(record: NextRecord): Record<string, unknown> {
  return {
    version: record.version,
    run: record.run.text,
    requestSha256: record.requestSha256,
    yesSha256: record.yesSha256,
    deadlineMilliseconds: record.deadlineMilliseconds,
    goodUntilMilliseconds: record.goodUntilMilliseconds,
  };
}

function parseRequestReference(
  raw: unknown,
  index: number,
): RequestReference | undefined {
  if (unknownFieldOf(raw, referenceFields) !== undefined) return undefined;
  const role = referenceRoles.find((entry) => entry === fieldOf(raw, "role"));
  const sha256 = sha256TextOf(fieldOf(raw, "sha256"));
  const file = fieldOf(raw, "file");
  const expectedFile = `given-${String(index + 1)}`;
  if (role === undefined || sha256 === undefined || file !== expectedFile)
    return undefined;
  return { role, sha256, file };
}

export function parseRequestRecord(raw: unknown): RequestRecord | undefined {
  if (unknownFieldOf(raw, requestFields) !== undefined) return undefined;
  if (fieldOf(raw, "version") !== 1) return undefined;
  const run = runKeyOf(fieldOf(raw, "run"));
  const caption = wordsIn(fieldOf(raw, "caption"));
  const prompt = wordsIn(fieldOf(raw, "prompt"));
  const size = imageSizes.find((entry) => entry === fieldOf(raw, "size"));
  const rawRefs = fieldOf(raw, "references");
  if (
    run === undefined ||
    caption === undefined ||
    prompt === undefined ||
    size === undefined ||
    fieldOf(raw, "quality") !== "medium" ||
    !Array.isArray(rawRefs) ||
    rawRefs.length > referenceLimit
  )
    return undefined;
  const references: RequestReference[] = [];
  for (let index = 0; index < rawRefs.length; index += 1) {
    const parsed = parseRequestReference(rawRefs[index], index);
    if (parsed === undefined) return undefined;
    references.push(parsed);
  }
  return {
    version: 1,
    run,
    caption,
    prompt,
    size,
    quality: "medium",
    references,
  };
}

export function requestRecordFrom(request: ImageRequest): RequestRecord {
  return {
    version: 1,
    run: request.run,
    caption: request.caption,
    prompt: request.prompt,
    size: request.size,
    quality: request.quality,
    references: request.references.map((reference, index) => ({
      role: reference.role,
      sha256: reference.sha256,
      file: `given-${String(index + 1)}`,
    })),
  };
}

export function requestRecordJson(
  record: RequestRecord,
): Record<string, unknown> {
  return {
    version: record.version,
    run: record.run.text,
    caption: record.caption,
    prompt: record.prompt,
    size: record.size,
    quality: record.quality,
    references: record.references.map(({ role, sha256, file }) => ({
      role,
      sha256,
      file,
    })),
  };
}

export function requestContentFrom(
  record: RequestRecord,
): RequestContent | undefined {
  return parseRequestContent({
    caption: record.caption,
    prompt: record.prompt,
    size: record.size,
    quality: record.quality,
    references: record.references.map(({ role, sha256 }) => ({ role, sha256 })),
  });
}

export function costUsCentsFrom(tokens: UsageCounts): number {
  const thousandthsOfCent =
    tokens.textInput * 5 + tokens.imageInput * 8 + tokens.output * 30;
  return Math.ceil(thousandthsOfCent / 1000) / 10;
}

export function captionInstruction(caption: string): string {
  return `Letter this caption in the picture, exactly as written: "${caption}"`;
}

export function programRequestFor(
  request: RequestRecord,
  referencePngs: readonly Uint8Array[],
  key: string,
): ProgramRequestSent {
  const promptText = `${request.prompt}\n${captionInstruction(request.caption)}`;
  const encoder = new TextEncoder();
  const baseBody = {
    model: pictureProgramModel,
    prompt: promptText,
    size: request.size,
    quality: request.quality,
    n: 1,
    output_format: "png",
    moderation: "auto",
  };
  const body =
    referencePngs.length > 0
      ? {
          ...baseBody,
          images: referencePngs.map((bytes) => ({
            image_url: `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`,
          })),
          store: false,
        }
      : baseBody;
  const bodyText = JSON.stringify(body);
  return {
    url: referencePngs.length > 0 ? editsAddress : generationsAddress,
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
    },
    bodyText,
    bodySha256: sha256Of(encoder.encode(bodyText)),
    promptSha256: sha256Of(encoder.encode(promptText)),
    captionSha256: sha256Of(encoder.encode(request.caption)),
    referenceSha256s: referencePngs.map((bytes) => sha256Of(bytes)),
  };
}
