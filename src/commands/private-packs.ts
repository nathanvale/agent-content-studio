import { lstatSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  RefusedArchetype,
  parseArchetype,
  plainArchetypeOf,
} from "../archetype/rules.ts";
import type { Archetype } from "../archetype/rules.ts";
import {
  RefusedPack,
  fieldOf,
  memeSettingsFields,
  packFields,
  parseMemePack,
  parsePackIdentity,
  parsePackReference,
} from "../pack/rules.ts";
import type { PackReference, Parsed, Refused } from "../pack/rules.ts";
import { codeOf } from "../reaction/folder-check.ts";
import { readBytes } from "../shared/read-bytes.ts";
import { hasKeyProblem } from "../shared/json-keys.ts";
import { decodeStrict, parseStrictJson } from "../shared/strict-text.ts";
import type { Wiring } from "./wiring.ts";

export const packsPart = "packs";
const archetypesPart = "archetypes";
type FolderPart = typeof packsPart | typeof archetypesPart;

const fileByteLimit = 256 * 1024;
const fileCountLimit = 200;
const lookAgain = "then run archetype list to check";
const unnamedFile = "(file name is not name@version.json)";

export type MemePacks = {
  readonly archetypes: readonly unknown[];
  readonly packs: readonly unknown[];
  readonly packsFolder: string;
  readonly privatePacks: {
    readonly folder: string;
    readonly references: ReadonlySet<string>;
  } | null;
  readonly folderProblem: Refused | null;
};

type PackWiring = Pick<
  Wiring,
  "archetypes" | "packs" | "packsFolder" | "privateFolder"
>;

type PrivateFile = {
  readonly reference: PackReference | null;
  readonly read: Parsed<unknown>;
};

function refuse(cause: string, repair: string): Refused {
  return { ok: false, cause, repair };
}

function folderRefusal(what: string, code: string | undefined): Refused {
  return refuse(
    `${what} cannot be read (${code ?? "error"}), so no private Pack was used`,
    `Check that your user can open it, ${lookAgain}.`,
  );
}

function rootProblem(folder: string): Refused | null {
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

function namesIn(folder: string, part: FolderPart): Parsed<readonly string[]> {
  const what = `The ${part} folder in the private folder`;
  try {
    const found = lstatSync(join(folder, part), { throwIfNoEntry: false });
    if (found === undefined) return { ok: true, value: [] };
    if (!found.isDirectory())
      return refuse(
        `${what} is a link or a file, so no private Pack was used`,
        `Make it a real folder, ${lookAgain}.`,
      );
    const names = readdirSync(join(folder, part)).filter(
      (name) => !name.startsWith(".") && name.toLowerCase().endsWith(".json"),
    );
    return names.length > fileCountLimit
      ? refuse(
          `${what} holds more than ${String(fileCountLimit)} JSON files, so no private Pack was used`,
          `Keep only the newest version of each, ${lookAgain}.`,
        )
      : { ok: true, value: names.toSorted() };
  } catch (error) {
    return folderRefusal(what, codeOf(error));
  }
}

function unreadable(
  noun: "Pack" | "Archetype",
  name: string,
  why: string,
): Refused {
  return refuse(
    `Private ${noun} ${name} ${why}`,
    `Mend that file in the private folder, ${lookAgain}.`,
  );
}

function referenceIn(
  raw: unknown,
  noun: "Pack" | "Archetype",
): PackReference | null {
  const identity = parsePackIdentity(raw, noun);
  return identity.ok
    ? `${identity.value.name}@${identity.value.version}`
    : null;
}

function privateFile(
  folder: string,
  part: FolderPart,
  fileName: string,
): PrivateFile {
  const noun = part === packsPart ? "Pack" : "Archetype";
  const reference = fileName.endsWith(".json")
    ? (parsePackReference(fileName.slice(0, -5)) ?? null)
    : null;
  const problem = (why: string): PrivateFile => ({
    reference,
    read: unreadable(noun, reference ?? unnamedFile, why),
  });
  if (reference === null)
    return problem("cannot be used until its file is named name@version.json");
  const read = readBytes(folder, join(part, fileName), fileByteLimit);
  switch (read.kind) {
    case "missing":
      return problem("went missing while it was read");
    case "locked":
    case "unopened":
      return problem(`cannot be read (${read.code})`);
    case "refused":
      return problem(
        `is not a regular file of at most ${String(fileByteLimit / 1024)} KiB with no symbolic or hard link`,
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
        ? { reference, read: { ok: true, value: json.value } }
        : problem("holds a different name or version from its file name");
    }
    default: {
      const unhandled: never = read;
      return unhandled;
    }
  }
}

function packProblemPart(raw: unknown): string {
  const settings = fieldOf(raw, "settings");
  const header = Object.fromEntries(
    packFields
      .filter((field) => field !== "settings")
      .map((field) => [field, fieldOf(raw, field)]),
  );
  if (!parseMemePack({ ...header, settings: {} }).ok)
    return "its $schema or packFormat";
  if (
    typeof settings !== "object" ||
    settings === null ||
    Array.isArray(settings)
  )
    return "its settings";
  const list = memeSettingsFields.find((field) => {
    const value = fieldOf(settings, field);
    return (
      value !== undefined &&
      !parseMemePack({ ...header, settings: { [field]: value } }).ok
    );
  });
  return list === undefined
    ? "a field or setting that a meme Pack does not have"
    : `its ${list}`;
}

function privatePack(
  { reference, read }: PrivateFile,
  builtIn: ReadonlySet<string>,
): unknown {
  const name = reference ?? unnamedFile;
  if (!read.ok) return new RefusedPack(name, read);
  if (builtIn.has(name))
    return new RefusedPack(
      name,
      refuse(
        `Private Pack ${name} has the same name and version as a built-in Pack`,
        `Give the private Pack another name, ${lookAgain}.`,
      ),
    );
  return parseMemePack(read.value).ok
    ? read.value
    : new RefusedPack(
        name,
        unreadable(
          "Pack",
          name,
          `does not follow the Pack format: check ${packProblemPart(read.value)}`,
        ),
      );
}

function privateArchetype(
  { reference, read }: PrivateFile,
  builtInNames: ReadonlySet<string>,
  loadedPacks: ReadonlySet<string>,
): unknown {
  const name = reference?.replace(/@\d+$/, "") ?? unnamedFile;
  if (!read.ok) return new RefusedArchetype(name, read);
  if (builtInNames.has(name) || plainArchetypeOf(name))
    return new RefusedArchetype(
      name,
      refuse(
        `Private Archetype ${name} has the same name as a built-in Archetype`,
        `Give the private Archetype another name, ${lookAgain}.`,
      ),
    );
  const parsed = parseArchetype(read.value);
  if (!parsed.ok)
    return new RefusedArchetype(
      name,
      unreadable(
        "Archetype",
        name,
        "does not follow the Archetype format: check its about and packs, and that it has no other field",
      ),
    );
  const absent = parsed.value.packs.find((pack) => !loadedPacks.has(pack));
  return absent === undefined
    ? read.value
    : new RefusedArchetype(
        name,
        refuse(
          `Private Archetype ${name} names Pack ${absent}, which is neither built in nor in the private folder`,
          `Add Pack ${absent} to the private folder, or correct the Archetype, ${lookAgain}.`,
        ),
      );
}

function builtInArchetypesOf(raw: readonly unknown[]): readonly Archetype[] {
  return raw.flatMap((entry) => {
    const parsed = parseArchetype(entry);
    return parsed.ok ? [parsed.value] : [];
  });
}

function checkedBuiltInArchetype(
  raw: unknown,
  privateOnly: ReadonlySet<string>,
): unknown {
  const parsed = parseArchetype(raw);
  const named = parsed.ok
    ? parsed.value.packs.find((pack) => privateOnly.has(pack))
    : undefined;
  return parsed.ok && named !== undefined
    ? new RefusedArchetype(
        parsed.value.name,
        refuse(
          `Built-in Archetype ${parsed.value.name} names Pack ${named}, which only the private folder holds`,
          "Upgrade or reinstall agent-content-studio: a built-in Archetype uses built-in Packs only.",
        ),
      )
    : raw;
}

function packReferencesIn(raw: readonly unknown[]): ReadonlySet<PackReference> {
  return new Set(
    raw.flatMap((entry) => {
      const reference = referenceIn(entry, "Pack");
      return reference === null ? [] : [reference];
    }),
  );
}

function withPrivateFiles(
  wiring: PackWiring,
  folder: string,
  packNames: readonly string[],
  archetypeNames: readonly string[],
): MemePacks {
  const builtIn = packReferencesIn(wiring.packs);
  const files = packNames.map((name) => privateFile(folder, packsPart, name));
  const packs = files.map((file) => privatePack(file, builtIn));
  const references = new Set(
    files.flatMap(({ reference }) => (reference === null ? [] : [reference])),
  );
  const builtInNames = new Set(
    builtInArchetypesOf(wiring.archetypes).map(({ name }) => name),
  );
  const archetypes = archetypeNames.map((name) =>
    privateArchetype(
      privateFile(folder, archetypesPart, name),
      builtInNames,
      new Set([...builtIn, ...references]),
    ),
  );
  const refusedNames = new Set(
    archetypes.flatMap((entry) =>
      entry instanceof RefusedArchetype ? [entry.name] : [],
    ),
  );
  const privateOnly = new Set(
    [...references].filter((reference) => !builtIn.has(reference)),
  );
  return {
    archetypes: [
      ...wiring.archetypes
        .filter((raw) => !refusedNames.has(String(fieldOf(raw, "name"))))
        .map((raw) => checkedBuiltInArchetype(raw, privateOnly)),
      ...archetypes,
    ],
    packs: [...wiring.packs, ...packs],
    packsFolder: wiring.packsFolder,
    privatePacks: { folder, references },
    folderProblem: null,
  };
}

export function memePacksOf(wiring: PackWiring): MemePacks {
  const { archetypes, packs, packsFolder } = wiring;
  const builtInOnly = (folderProblem: Refused | null): MemePacks => ({
    archetypes,
    packs,
    packsFolder,
    privatePacks: null,
    folderProblem,
  });
  const setting = wiring.privateFolder();
  switch (setting.status) {
    case "not-set":
      return builtInOnly(null);
    case "unusable":
      return builtInOnly(
        refuse(
          `The private-folder Setting in ${setting.where} cannot be used, so no private Pack was used`,
          `Check that ${setting.where} is one JSON object your user can read, and that private-folder in it names an existing folder, outside every copy of this repository, by its absolute path. Run meme brief --archetype dry-wit to see the exact cause.`,
        ),
      );
    case "set": {
      const root = rootProblem(setting.path);
      if (root !== null) return builtInOnly(root);
      const packNames = namesIn(setting.path, packsPart);
      if (!packNames.ok) return builtInOnly(packNames);
      const archetypeNames = namesIn(setting.path, archetypesPart);
      if (!archetypeNames.ok) return builtInOnly(archetypeNames);
      return withPrivateFiles(
        wiring,
        setting.path,
        packNames.value,
        archetypeNames.value,
      );
    }
    default: {
      const unhandled: never = setting;
      return unhandled;
    }
  }
}
