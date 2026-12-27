import { basename, dirname, resolve } from "node:path";
import { parseConcept } from "../concept/rules.ts";
import type { Concept } from "../concept/rules.ts";
import { sha256Of } from "../keep/rules.ts";
import type { Parsed } from "../pack/rules.ts";
import { readBytes } from "../shared/read-bytes.ts";
import { decodeStrict, parseStrictJson } from "../shared/strict-text.ts";

export type Source = {
  readonly name: string;
  readonly text: string;
  readonly sha256: string;
};

const sourceLimitBytes = 1024 * 1024;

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
    value: { name, text: decoded.text, sha256: sha256Of(bytes) },
  };
}

type GivenFile = {
  readonly noun: "Source" | "Concept";
  readonly flag: "--source" | "--concept";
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

export function readConcept(
  path: string,
  folder: string,
): Parsed<{ readonly concept: Concept; readonly bytes: Uint8Array }> {
  const given = readGivenFile(path, folder, {
    noun: "Concept",
    flag: "--concept",
    format: "JSON",
  });
  if (!given.ok) return given;
  const { bytes } = given.value;
  const json = parseStrictJson(bytes);
  if (json.kind !== "ok")
    return {
      ok: false,
      cause: "The Concept is not UTF-8 JSON",
      repair: "Save the Concept as UTF-8 JSON, then run this command again.",
    };
  const concept = parseConcept(json.value);
  return concept.ok
    ? { ok: true, value: { concept: concept.value, bytes } }
    : concept;
}
