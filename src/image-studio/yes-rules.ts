import {
  parseImageRunStudio,
  parseStoredReferences,
} from "../concept/rules.ts";
import { sha256Of } from "../keep/rules.ts";
import { fieldOf, sha256TextOf } from "../pack/rules.ts";
import { parseStrictJson } from "../shared/strict-text.ts";
import type { RequestRecord } from "./rules.ts";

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
  const studio = parseImageRunStudio(fieldOf(raw, "imageStudio"));
  if (
    studio === undefined ||
    studio.kind !== "studio" ||
    studio.studio !== "openai"
  )
    return false;
  if (fieldOf(raw, "run") !== request.run.text) return false;
  if (fieldOf(raw, "caption") !== request.caption) return false;
  if (fieldOf(raw, "prompt") !== request.prompt) return false;
  if (fieldOf(raw, "size") !== request.size) return false;
  if (fieldOf(raw, "quality") !== request.quality) return false;
  return referencesMatch(fieldOf(raw, "references"), request.references);
}
