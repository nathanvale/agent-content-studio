import { basename, dirname, resolve } from "node:path";
import { sha256Of } from "../keep/rules.ts";
import type { Parsed } from "../settings/rules.ts";
import { readBytes } from "../shared/read-bytes.ts";
import { decodeStrict } from "./strict-text.ts";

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

export function readSource(path: string, folder: string): Parsed<Source> {
  const full = resolve(folder, path);
  const name = basename(full);
  const read = readBytes(dirname(full), name, sourceLimitBytes);
  switch (read.kind) {
    case "read":
      return sourceFromBytes(name, read.bytes);
    case "missing":
      return {
        ok: false,
        cause: `No Source file at ${path}`,
        repair: "Pass --source with the path of an existing Markdown file.",
      };
    case "unopened":
      return {
        ok: false,
        cause: `The Source ${path} cannot be read (${read.code})`,
        repair:
          "Check the path and its disk, or pass --source with another file.",
      };
    case "locked":
      return {
        ok: false,
        cause: `The Source ${path} cannot be read (${read.code})`,
        repair:
          "Give your user read permission on it and its folders, or pass --source with a file your user can read.",
      };
    case "refused":
      return {
        ok: false,
        cause: read.message,
        repair: "Pass --source with a regular file of at most 1 MB.",
      };
    default: {
      const unhandled: never = read;
      return unhandled;
    }
  }
}
