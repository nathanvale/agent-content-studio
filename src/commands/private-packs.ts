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
  packSha256Of,
  packFields,
  parseMemePack,
} from "../pack/rules.ts";
import type { PackReference, Parsed, Refused } from "../pack/rules.ts";
import {
  archetypesPart,
  lookAgain,
  namesIn,
  packsPart,
  privateJson,
  referenceIn,
  refuse,
  rootProblem,
  missingNameText,
  unreadable,
  activeVersions,
} from "./private-parts.ts";
import type { PrivateJson, ActiveVersions } from "./private-parts.ts";
import { lockProblemFor } from "./pack-locks.ts";
import type { LockCheck } from "./pack-locks.ts";
import type { Wiring } from "./wiring.ts";

export type MemePacks = {
  readonly archetypes: readonly unknown[];
  readonly packs: readonly unknown[];
  readonly packsFolder: string;
  readonly privatePacks: {
    readonly folder: string;
    readonly references: ReadonlySet<string>;
    readonly archetypeSha256s: ReadonlyMap<string, string>;
    readonly notInUse: {
      readonly archetypes: readonly PackReference[];
      readonly packs: readonly PackReference[];
    };
  } | null;
  readonly folderProblem: Refused | null;
};

type PackWiring = Pick<
  Wiring,
  "archetypes" | "packs" | "packsFolder" | "privateFolder"
>;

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
  folder: string,
  { reference, read }: PrivateJson,
  builtIn: ReadonlySet<string>,
  lockCheck: LockCheck,
): unknown {
  const name = reference ?? missingNameText;
  if (!read.ok) return new RefusedPack(name, read);
  if (builtIn.has(name))
    return new RefusedPack(
      name,
      refuse(
        `Private Pack ${name} has the same name and version as a built-in Pack`,
        `Give the private Pack another name, ${lookAgain}.`,
      ),
    );
  const locked =
    reference === null
      ? null
      : lockProblemFor(
          folder,
          {
            part: packsPart,
            reference,
            sha256: packSha256Of(read.value.raw),
          },
          lockCheck,
        );
  if (locked !== null) return new RefusedPack(name, locked);
  return parseMemePack(read.value.raw).ok
    ? read.value.raw
    : new RefusedPack(
        name,
        unreadable(
          "Pack",
          name,
          `does not follow the Pack format: check ${packProblemPart(read.value.raw)}`,
        ),
      );
}

function privateArchetype(
  folder: string,
  { reference, read }: PrivateJson,
  builtInNames: ReadonlySet<string>,
  loadedPacks: ReadonlySet<string>,
  lockCheck: LockCheck,
): unknown {
  const name = reference?.replace(/@\d+$/, "") ?? missingNameText;
  if (!read.ok) return new RefusedArchetype(name, read);
  if (builtInNames.has(name) || plainArchetypeOf(name))
    return new RefusedArchetype(
      name,
      refuse(
        `Private Archetype ${name} has the same name as a built-in Archetype`,
        `Give the private Archetype another name, ${lookAgain}.`,
      ),
    );
  const locked =
    reference === null
      ? null
      : lockProblemFor(
          folder,
          {
            part: archetypesPart,
            reference,
            sha256: packSha256Of(read.value.raw),
          },
          lockCheck,
        );
  if (locked !== null) return new RefusedArchetype(name, locked);
  const parsed = parseArchetype(read.value.raw);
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
    ? read.value.raw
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

export function packReferencesIn(
  raw: readonly unknown[],
): ReadonlySet<PackReference> {
  return new Set(
    raw.flatMap((entry) => {
      const reference = referenceIn(entry, "Pack");
      return reference === null ? [] : [reference];
    }),
  );
}

type PrivateJsonFound = {
  readonly archetypeFiles: readonly PrivateJson[];
  readonly packs: ActiveVersions;
  readonly notInUse: NonNullable<MemePacks["privatePacks"]>["notInUse"];
};

function packsNamedIn(files: readonly PrivateJson[]): Set<PackReference> {
  return new Set(
    files.flatMap(({ read }) => {
      const parsed = read.ok ? parseArchetype(read.value.raw) : read;
      return parsed.ok ? parsed.value.packs : [];
    }),
  );
}

export function privatePacksIn(
  folder: string,
  builtIn: ReadonlySet<PackReference>,
): Parsed<PrivateJsonFound> {
  const packNames = namesIn(folder, packsPart);
  if (!packNames.ok) return packNames;
  const archetypeNames = namesIn(folder, archetypesPart);
  if (!archetypeNames.ok) return archetypeNames;
  const archetypes = activeVersions(archetypesPart, archetypeNames.value);
  if (!archetypes.ok) return archetypes;
  const archetypeFiles = archetypes.value.fileNames.map((name) =>
    privateJson(folder, archetypesPart, name),
  );
  const packs = activeVersions(
    packsPart,
    packNames.value,
    new Set([...builtIn, ...packsNamedIn(archetypeFiles)]),
  );
  return packs.ok
    ? {
        ok: true,
        value: {
          archetypeFiles,
          packs: packs.value,
          notInUse: {
            archetypes: archetypes.value.notInUse,
            packs: packs.value.notInUse,
          },
        },
      }
    : packs;
}

function archetypeSha256sIn(
  files: readonly PrivateJson[],
): ReadonlyMap<string, string> {
  return new Map(
    files.flatMap(({ reference, read }) =>
      reference === null || !read.ok
        ? []
        : [[reference, packSha256Of(read.value.raw)] as const],
    ),
  );
}

function withPrivateFiles(
  wiring: PackWiring,
  folder: string,
  {
    archetypeFiles,
    packs: { fileNames, references: all },
    notInUse,
  }: PrivateJsonFound,
  lockCheck: LockCheck,
): MemePacks {
  const builtIn = packReferencesIn(wiring.packs);
  const files = fileNames.map((name) => privateJson(folder, packsPart, name));
  const packs = files.map((file) =>
    privatePack(folder, file, builtIn, lockCheck),
  );
  const references = new Set(all);
  const builtInNames = new Set(
    builtInArchetypesOf(wiring.archetypes).map(({ name }) => name),
  );
  const archetypes = archetypeFiles.map((file) =>
    privateArchetype(
      folder,
      file,
      builtInNames,
      new Set([...builtIn, ...references]),
      lockCheck,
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
    privatePacks: {
      folder,
      references,
      archetypeSha256s: archetypeSha256sIn(
        archetypeFiles.filter(
          (_file, index) => !(archetypes[index] instanceof RefusedArchetype),
        ),
      ),
      notInUse,
    },
    folderProblem: null,
  };
}

export function memePacksOf(
  wiring: PackWiring,
  lockCheck: LockCheck = "refuse",
): MemePacks {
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
      const files = privatePacksIn(
        setting.path,
        packReferencesIn(wiring.packs),
      );
      return files.ok
        ? withPrivateFiles(wiring, setting.path, files.value, lockCheck)
        : builtInOnly(files);
    }
    default: {
      const unhandled: never = setting;
      return unhandled;
    }
  }
}
