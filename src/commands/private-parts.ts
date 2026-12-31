import { lstatSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { sha256Of } from "../keep/rules.ts";
import { activeReferencesOf } from "../pack/next-version.ts";
import { parsePackIdentity, parsePackReference } from "../pack/rules.ts";
import type { PackReference, Parsed, Refused } from "../pack/rules.ts";
import { codeOf } from "../reaction/folder-check.ts";
import { readBytes } from "../shared/read-bytes.ts";
import { hasKeyProblem } from "../shared/json-keys.ts";
import { decodeStrict, parseStrictJson } from "../shared/strict-text.ts";

export const packsPart = "packs";
export const archetypesPart = "archetypes";
export type FolderPart = typeof packsPart | typeof archetypesPart;

export const packByteLimit = 256 * 1024;
const packCountLimit = 200;
const permissionBits = 0o777;
export const lookAgain = "then run archetype list to check";
export const missingNameText = "(file name is not name@version.json)";

export type PrivateJson = {
  readonly reference: PackReference | null;
  readonly read: Parsed<{
    readonly raw: unknown;
    readonly sha256: string;
    readonly mode: number;
  }>;
};

export function refuse(cause: string, repair: string): Refused {
  return { ok: false, cause, repair };
}

function folderRefusal(what: string, code: string | undefined): Refused {
  return refuse(
    `${what} cannot be read (${code ?? "error"}), so no private Pack was used`,
    `Check that your user can open it, ${lookAgain}.`,
  );
}

export function rootProblem(folder: string): Refused | null {
  try {
    return statSync(folder).isDirectory()
      ? null
      : refuse(
          "The private folder is not a folder, so no private Pack was used",
          `Point the private-folder Setting at a folder, ${lookAgain}.`,
        );
  } catch (error) {
    const code = codeOf(error);
    return code === "ENOENT" || code === "ENOTDIR"
      ? refuse(
          "The private folder is missing, so no private Pack was used",
          `Restore it, or correct the private-folder Setting, ${lookAgain}.`,
        )
      : folderRefusal("The private folder", code);
  }
}

export function jsonNamesIn(names: readonly string[]): readonly string[] {
  const here = names.map((name) =>
    name.replace(/^\.(?<waiting>.+\.json)\.icloud$/i, "$<waiting>"),
  );
  return [...new Set(here)].filter(
    (name) => !name.startsWith(".") && name.toLowerCase().endsWith(".json"),
  );
}

export function namesIn(
  folder: string,
  part: FolderPart,
): Parsed<readonly string[]> {
  const what = `The ${part} folder in the private folder`;
  try {
    const found = lstatSync(join(folder, part), { throwIfNoEntry: false });
    if (found === undefined) return { ok: true, value: [] };
    if (!found.isDirectory())
      return refuse(
        `${what} is a link or a file, so no private Pack was used`,
        `Make it a real folder, ${lookAgain}.`,
      );
    const names = jsonNamesIn(readdirSync(join(folder, part)));
    return { ok: true, value: names.toSorted() };
  } catch (error) {
    return folderRefusal(what, codeOf(error));
  }
}

export function unreadable(
  noun: "Pack" | "Archetype",
  name: string,
  why: string,
): Refused {
  return refuse(
    `Private ${noun} ${name} ${why}`,
    `Mend that file in the private folder, ${lookAgain}.`,
  );
}

export function referenceIn(
  raw: unknown,
  noun: "Pack" | "Archetype",
): PackReference | null {
  const identity = parsePackIdentity(raw, noun);
  return identity.ok
    ? `${identity.value.name}@${identity.value.version}`
    : null;
}

export function referenceOfName(fileName: string): PackReference | null {
  return fileName.endsWith(".json")
    ? (parsePackReference(fileName.slice(0, -5)) ?? null)
    : null;
}

export function privateJson(
  folder: string,
  part: FolderPart,
  fileName: string,
): PrivateJson {
  const noun = part === packsPart ? "Pack" : "Archetype";
  const reference = referenceOfName(fileName);
  const problem = (why: string): PrivateJson => ({
    reference,
    read: unreadable(noun, reference ?? missingNameText, why),
  });
  if (reference === null)
    return problem("cannot be used until its file is named name@version.json");
  const read = readBytes(folder, join(part, fileName), packByteLimit);
  switch (read.kind) {
    case "missing":
      return problem(
        "went missing while it was read, or iCloud has not downloaded it to this computer",
      );
    case "locked":
    case "unopened":
      return problem(`cannot be read (${read.code})`);
    case "refused":
      return problem(
        `is not a regular file of at most ${String(packByteLimit / 1024)} KiB with no symbolic or hard link`,
      );
    case "read": {
      const json = parseStrictJson(read.bytes);
      const decoded = decodeStrict(read.bytes);
      if (json.kind !== "ok" || decoded.kind !== "ok")
        return problem("is not UTF-8 JSON");
      if (hasKeyProblem(decoded.text))
        return problem(
          "has two entries with one name in the same place. To keep what was used until now, put the last entry's value where the first entry is, and remove the other",
        );
      return referenceIn(json.value, noun) === reference
        ? {
            reference,
            read: {
              ok: true,
              value: {
                raw: json.value,
                sha256: sha256Of(read.bytes),
                mode: read.facts.mode & permissionBits,
              },
            },
          }
        : problem("holds a different name or version from its file name");
    }
    default: {
      const unhandled: never = read;
      return unhandled;
    }
  }
}

export type ActiveVersions = {
  readonly fileNames: readonly string[];
  readonly references: readonly PackReference[];
  readonly notInUse: readonly PackReference[];
};

export function activeVersions(
  part: FolderPart,
  fileNames: readonly string[],
  named: ReadonlySet<PackReference> = new Set(),
): Parsed<ActiveVersions> {
  const references = fileNames.flatMap((name) => {
    const reference = referenceOfName(name);
    return reference === null ? [] : [reference];
  });
  const newest = new Set(activeReferencesOf(references));
  const notInUse = references.filter(
    (reference) => !newest.has(reference) && !named.has(reference),
  );
  const older = new Set(notInUse.map((reference) => `${reference}.json`));
  const inUse = fileNames.filter((name) => !older.has(name));
  return inUse.length > packCountLimit
    ? refuse(
        `The ${part} folder in the private folder holds more than ${String(packCountLimit)} JSON files, not counting older versions, so no private Pack was used`,
        `Move the ones you no longer use out of it, ${lookAgain}.`,
      )
    : { ok: true, value: { fileNames: inUse, references, notInUse } };
}
