import { basename, dirname, resolve } from "node:path";
import { parseConcept } from "../concept/rules.ts";
import type { Concept } from "../concept/rules.ts";
import { parseOutline } from "../infographic/rules.ts";
import type { Outline } from "../infographic/rules.ts";
import { sha256Of } from "../keep/rules.ts";
import type { Parsed } from "../pack/rules.ts";
import { readBytes } from "../shared/read-bytes.ts";
import { decodeStrict, parseStrictJson } from "../shared/strict-text.ts";

export type Source = {
  readonly name: string;
  readonly text: string;
  readonly bytes: Uint8Array;
  readonly sha256: string;
};

export const sourceLimitBytes = 1024 * 1024;

export function sourceFromBytes(
  name: string,
  bytes: Uint8Array,
): Parsed<Source> {
  const decoded = decodeStrict(bytes);
  if (decoded.kind === "not-utf8")
    return {
      ok: false,
      cause: `The Source ${name} is not UTF-8 text: ${decoded.cause.message}`,
      repair: "Save the Source as UTF-8 Markdown, then run this command again.",
    };
  return {
    ok: true,
    value: { name, text: decoded.text, bytes, sha256: sha256Of(bytes) },
  };
}

type GivenFile = {
  readonly noun: "Source" | "Concept" | "Outline";
  readonly flag: "--source" | "--concept" | "--outline";
  readonly format: "Markdown" | "JSON";
};

function readGivenFile(
  path: string,
  folder: string,
  { noun, flag, format }: GivenFile,
): Parsed<{ readonly name: string; readonly bytes: Uint8Array }> {
  const full = resolve(folder, path);
  const name = basename(full);
  const read = readBytes(dirname(full), name, sourceLimitBytes);
  switch (read.kind) {
    case "read":
      return { ok: true, value: { name, bytes: read.bytes } };
    case "missing":
      return {
        ok: false,
        cause: `No ${noun} file at ${path}`,
        repair: `Pass ${flag} with the path of an existing ${format} file.`,
      };
    case "unopened":
      return {
        ok: false,
        cause: `The ${noun} ${path} cannot be read (${read.code})`,
        repair: `Check the path and its disk, or pass ${flag} with another file.`,
      };
    case "locked":
      return {
        ok: false,
        cause: `The ${noun} ${path} cannot be read (${read.code})`,
        repair: `Give your user read permission on it and its folders, or pass ${flag} with a file your user can read.`,
      };
    case "refused":
      return {
        ok: false,
        cause: read.message,
        repair: `Pass ${flag} with a regular file of at most 1 MB.`,
      };
    default: {
      const unhandled: never = read;
      return unhandled;
    }
  }
}

export function readSource(path: string, folder: string): Parsed<Source> {
  const given = readGivenFile(path, folder, {
    noun: "Source",
    flag: "--source",
    format: "Markdown",
  });
  return given.ok
    ? sourceFromBytes(given.value.name, given.value.bytes)
    : given;
}

function readGivenJson(
  path: string,
  folder: string,
  noun: "Concept" | "Outline",
): Parsed<{ readonly raw: unknown; readonly bytes: Uint8Array }> {
  const given = readGivenFile(path, folder, {
    noun,
    flag: noun === "Concept" ? "--concept" : "--outline",
    format: "JSON",
  });
  if (!given.ok) return given;
  const { bytes } = given.value;
  const json = parseStrictJson(bytes);
  return json.kind === "ok"
    ? { ok: true, value: { raw: json.value, bytes } }
    : {
        ok: false,
        cause: `The ${noun} is not UTF-8 JSON`,
        repair: `Save the ${noun} as UTF-8 JSON, then run this command again.`,
      };
}

export function readConcept(
  path: string,
  folder: string,
): Parsed<{ readonly concept: Concept; readonly bytes: Uint8Array }> {
  const given = readGivenJson(path, folder, "Concept");
  if (!given.ok) return given;
  const concept = parseConcept(given.value.raw);
  return concept.ok
    ? {
        ok: true,
        value: { concept: concept.value, bytes: given.value.bytes },
      }
    : concept;
}

export function readOutline(
  path: string,
  folder: string,
  noteText: string,
): Parsed<{ readonly outline: Outline; readonly sha256: string }> {
  const given = readGivenJson(path, folder, "Outline");
  if (!given.ok) return given;
  const { raw, bytes } = given.value;
  const outline = parseOutline(raw, noteText);
  return outline.ok
    ? { ok: true, value: { outline: outline.value, sha256: sha256Of(bytes) } }
    : outline;
}
