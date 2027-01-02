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

function cleanReadableText(text: string): string {
  let replaced = "";
  for (const ch of text) {
    replaced +=
      hasDisallowedChar(ch) || !ch.isWellFormed() || /\s/.test(ch) ? " " : ch;
  }
  return replaced.replace(/ +/g, " ").replace(/^[. ]+|[. ]+$/g, "");
}

function readableBaseNameFromCaption(caption: string): string {
  const collapsed = cleanReadableText(caption);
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

const infographicSuffix = " infographic";
const infographicPrefixLimit = readableNameLimit - infographicSuffix.length;

function stripInlineMarkdown(text: string): string {
  let current = text;
  for (let pass = 0; pass < 4; pass += 1) {
    const next = current
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/!?\[([^\]]*)\]\[[^\]]*\]/g, "$1")
      .replace(/`+([^`]*)`+/g, "$1")
      .replace(/\*\*\*([^*\n]+)\*\*\*/g, "$1")
      .replace(/___([^_\n]+)___/g, "$1")
      .replace(/\*\*([^*\n]+)\*\*/g, "$1")
      .replace(/__([^_\n]+)__/g, "$1")
      .replace(/\*([^*\n]+)\*/g, "$1")
      .replace(/(?<![\p{L}\p{N}])_([^_\n]+)_(?![\p{L}\p{N}])/gu, "$1");
    if (next === current) break;
    current = next;
  }
  return current;
}

type Fence = { readonly char: "`" | "~"; readonly length: number };

function fenceOpenedBy(line: string): Fence | null {
  const open = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  const marker = open?.[1];
  if (marker === undefined) return null;
  const char = marker[0] === "~" ? "~" : "`";
  if (char === "`" && (open?.[2] ?? "").includes("`")) return null;
  return { char, length: marker.length };
}

function closesFence(line: string, fence: Fence): boolean {
  const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
  const marker = close?.[1];
  return (
    marker !== undefined &&
    marker[0] === fence.char &&
    marker.length >= fence.length
  );
}

const headingReadLimit = 1_000;

function headingTextOf(line: string): string | undefined {
  if (!line.startsWith("# ")) return undefined;
  const stripped = line
    .slice(2, headingReadLimit)
    .replace(/(?:^|[ \t])#+[ \t]*$/, "")
    .trim();
  const plain = stripInlineMarkdown(stripped).trim();
  return plain === "" ? undefined : plain;
}

function firstMarkdownHeading(noteText: string): string | undefined {
  let fence: Fence | null = null;
  for (const line of noteText.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/)) {
    if (fence !== null) {
      if (closesFence(line, fence)) fence = null;
      continue;
    }
    fence = fenceOpenedBy(line);
    if (fence !== null) continue;
    const heading = headingTextOf(line);
    if (heading !== undefined) return heading;
  }
  return undefined;
}

function withoutInfographicEnding(title: string): string {
  return title
    .replace(/[.?! ]+$/, "")
    .replace(/(?:^|\s)infographic$/i, "")
    .replace(/[.?! ]+$/, "");
}

function infographicTitleFrom(raw: string): string | undefined {
  const cleaned = cleanReadableText(raw).replace(/^[. ]+|[.?! ]+$/g, "");
  if (cleaned === "") return undefined;
  const cut = withoutInfographicEnding(
    cutAtWord(withoutInfographicEnding(cleaned), infographicPrefixLimit),
  );
  return cut === "" ? "Infographic" : `${cut}${infographicSuffix}`;
}

export function readableInfographicBaseNameOf(input: {
  readonly noteText: string;
  readonly keyMessage: string;
}): string {
  const heading = firstMarkdownHeading(input.noteText);
  const fromHeading =
    heading === undefined ? undefined : infographicTitleFrom(heading);
  if (fromHeading !== undefined) return fromHeading;
  return infographicTitleFrom(input.keyMessage) ?? "Infographic";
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
