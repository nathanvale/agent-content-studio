import {
  parseImageRunStudio,
  parseStoredReferences,
  type ImageRequest,
} from "../concept/rules.ts";
import { sha256Of } from "../keep/rules.ts";
import { fieldOf, sha256TextOf } from "../pack/rules.ts";
import type { ImageYes } from "../shared/ports.ts";
import { parseStrictJson } from "../shared/strict-text.ts";
import {
  parseRequestRecord,
  referenceByteLimit,
  referenceLimit,
  requestRecordFrom,
  requestRecordJson,
  type RequestRecord,
} from "./rules.ts";

function referencesMatch(
  rawReferences: unknown,
  expected: RequestRecord["references"],
): boolean {
  const parsed = parseStoredReferences(rawReferences);
  if (parsed === undefined || parsed.length !== expected.length) return false;
  for (let index = 0; index < expected.length; index += 1) {
    const left = parsed[index];
    const right = expected[index];
    if (
      left === undefined ||
      right === undefined ||
      left.role !== right.role ||
      left.sha256 !== right.sha256
    )
      return false;
  }
  return true;
}

function yesContentOf(raw: unknown): unknown {
  if (fieldOf(raw, "imageStudio") === undefined)
    return fieldOf(raw, "studio") === "openai"
      ? fieldOf(raw, "sends")
      : undefined;
  const studio = parseImageRunStudio(fieldOf(raw, "imageStudio"));
  return studio?.kind === "studio" && studio.studio === "openai"
    ? raw
    : undefined;
}

export function yesMatchesRequest(
  yesBytes: Uint8Array,
  expectedSha256: string,
  request: RequestRecord,
): boolean {
  if (
    sha256TextOf(expectedSha256) === undefined ||
    sha256Of(yesBytes) !== expectedSha256
  )
    return false;
  const parsed = parseStrictJson(yesBytes);
  if (parsed.kind !== "ok") return false;
  const raw = parsed.value;
  if (fieldOf(raw, "run") !== request.run.text) return false;
  const content = yesContentOf(raw);
  if (fieldOf(content, "caption") !== request.caption) return false;
  if (fieldOf(content, "prompt") !== request.prompt) return false;
  if (fieldOf(content, "size") !== request.size) return false;
  if (fieldOf(content, "quality") !== request.quality) return false;
  return referencesMatch(fieldOf(content, "references"), request.references);
}

export function parseRequestAndYes(
  request: ImageRequest,
  yes: ImageYes,
):
  | {
      readonly ok: true;
      readonly record: RequestRecord;
      readonly yesBytes: Uint8Array;
    }
  | {
      readonly ok: false;
      readonly refusal: {
        readonly kind: "refused";
        readonly cause: string;
        readonly repair: string;
      };
    } {
  const refused = (cause: string, repair: string) => ({
    ok: false as const,
    refusal: { kind: "refused" as const, cause, repair },
  });
  if (request.references.length > referenceLimit)
    return refused(
      `The request has ${String(request.references.length)} reference pictures, over the limit of ${String(referenceLimit)}.`,
      `Pass at most ${String(referenceLimit)} reference pictures.`,
    );
  for (const reference of request.references) {
    if (reference.bytes.length > referenceByteLimit)
      return refused(
        "A reference picture is larger than the 10 MiB limit.",
        "Use reference pictures smaller than 10 MiB.",
      );
    if (sha256Of(reference.bytes) !== reference.sha256)
      return refused(
        "A reference picture does not match its SHA-256 digest.",
        "Check the reference picture bytes and digest, then try again.",
      );
  }
  const parsedRecord = parseRequestRecord(
    requestRecordJson(requestRecordFrom(request)),
  );
  if (parsedRecord === undefined)
    return refused(
      "The image request has invalid fields.",
      "Check caption, prompt, size, quality and references, then try again.",
    );
  const yesBytes = new TextEncoder().encode(yes.planText);
  if (!yesMatchesRequest(yesBytes, yes.sha256, parsedRecord))
    return refused(
      "The yes does not match this image request.",
      "Run meme make plan again and give the new yes.",
    );
  return { ok: true, record: parsedRecord, yesBytes };
}
