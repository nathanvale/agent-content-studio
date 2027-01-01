import type { Parsed } from "../../pack/rules.ts";
import { localDayMonth } from "../../spending/rules.ts";
import { sha256Of } from "../rules.ts";

const readableNameLimit = 80;
export const readableVersionLimit = 20;

const wholeCharacters = new Intl.Segmenter("en", { granularity: "grapheme" });
const forbiddenNameChars = /[/:\\]/;
const uuidV7Pattern =
  /^([0-9a-f]{8})-([0-9a-f]{4})-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function isDisallowedCode(code: number): boolean {
  return (
    code <= 0x1f ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x2028 ||
    code === 0x2029
  );
}

function hasDisallowedChar(text: string): boolean {
  if (forbiddenNameChars.test(text)) return true;
  for (let index = 0; index < text.length; index += 1) {
    if (isDisallowedCode(text.charCodeAt(index))) return true;
  }
  return false;
}

export function parseConceptName(raw: unknown): Parsed<string | undefined> {
  if (raw === undefined) return { ok: true, value: undefined };
  const repair =
    'Give "name" 1 to 80 plain one-line characters with no control characters, "/", ":" or "\\", and no leading or trailing dot or space (or omit "name" to use the caption).';
  if (typeof raw !== "string")
    return { ok: false, cause: 'The Concept "name" is not text', repair };
  if (raw.length === 0 || raw.trim() === "")
    return { ok: false, cause: 'The Concept "name" is empty', repair };
  if (raw.length > readableNameLimit)
    return {
      ok: false,
      cause: `The Concept "name" is ${String(raw.length)} characters, over the ${String(readableNameLimit)} character limit`,
      repair,
    };
  if (hasDisallowedChar(raw) || !raw.isWellFormed())
    return {
      ok: false,
      cause:
        'The Concept "name" holds a character Drive or a Mac cannot hold safely',
      repair,
    };
  if (raw.trim() !== raw || raw.startsWith(".") || raw.endsWith("."))
    return {
      ok: false,
      cause: 'The Concept "name" starts or ends with a dot or space',
      repair,
    };
  return { ok: true, value: raw };
}

function cutAtWord(text: string, limit: number): string {
  if (text.length <= limit) return text;
  let slice = "";
  for (const { segment } of wholeCharacters.segment(text)) {
    if (slice.length + segment.length > limit) break;
    slice += segment;
  }
  if (text[slice.length] === " ") return slice;
  const lastSpace = slice.lastIndexOf(" ");
  return lastSpace > 0 ? slice.slice(0, lastSpace) : slice;
}

function readableBaseNameFromCaption(caption: string): string {
  let replaced = "";
  for (const ch of caption) {
    replaced +=
      hasDisallowedChar(ch) || !ch.isWellFormed() || /\s/.test(ch) ? " " : ch;
  }
  const collapsed = replaced.replace(/ +/g, " ").replace(/^[. ]+|[. ]+$/g, "");
  const cut = cutAtWord(collapsed, readableNameLimit).replace(
    /^[. ]+|[. ]+$/g,
    "",
  );
  return cut === "" ? "Meme" : cut;
}

export function readableBaseNameOf(concept: {
  readonly name?: string;
  readonly caption: string;
}): string {
  return concept.name ?? readableBaseNameFromCaption(concept.caption);
}

function runKeyTimestampMs(key: string): number | undefined {
  const withoutArtifact = key.startsWith("art-") ? key.slice(4) : key;
  const raw = withoutArtifact.startsWith("run-")
    ? withoutArtifact.slice(4)
    : withoutArtifact;
  const match = uuidV7Pattern.exec(raw);
  if (match === null) return undefined;
  const hex = `${match[1] ?? ""}${match[2] ?? ""}`;
  const milliseconds = Number.parseInt(hex, 16);
  return Number.isSafeInteger(milliseconds) ? milliseconds : undefined;
}

export function readableDayOf(
  artifactOrRunKey: string,
  clock: { now(): number; readonly timeZone: string },
): string {
  const ms = runKeyTimestampMs(artifactOrRunKey) ?? clock.now();
  return localDayMonth(ms, clock.timeZone).day;
}

function readableFileName(baseName: string, day: string, version = 1): string {
  return version <= 1
    ? `${baseName} (${day}).png`
    : `${baseName} v${String(version)} (${day}).png`;
}

export function readableCandidateNames(
  baseName: string,
  day: string,
): readonly string[] {
  const names: string[] = [];
  for (let version = 1; version <= readableVersionLimit; version += 1) {
    names.push(readableFileName(baseName, day, version));
  }
  return names;
}

export function readableYesSha256(input: {
  readonly contentHash: string;
  readonly folder: string;
  readonly fileName: string;
}): string {
  return sha256Of(
    new TextEncoder().encode(
      JSON.stringify({
        contentHash: input.contentHash,
        folder: input.folder,
        fileName: input.fileName,
      }),
    ),
  );
}

export function matchReadableYes(input: {
  readonly yes: string;
  readonly contentHash: string;
  readonly folder: string;
  readonly baseName: string;
  readonly day: string;
}): string | undefined {
  for (const fileName of readableCandidateNames(input.baseName, input.day)) {
    if (
      readableYesSha256({
        contentHash: input.contentHash,
        folder: input.folder,
        fileName,
      }) === input.yes
    )
      return fileName;
  }
  return undefined;
}
