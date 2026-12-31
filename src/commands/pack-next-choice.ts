import { join } from "node:path";
import { parseArchetype } from "../archetype/rules.ts";
import { sha256Of } from "../keep/rules.ts";
import {
  freeReferenceFor,
  jsonTextWith,
  packIdentityOf,
  versionsOf,
} from "../pack/next-version.ts";
import { parseMemePack } from "../pack/rules.ts";
import type { PackReference, Parsed, Refused } from "../pack/rules.ts";
import { allNamesIn, isPartialWrite } from "./pack-next-write.ts";
import type { NextVersion, SourceVersion } from "./pack-next-write.ts";
import { lockedNamesIn, damagedLock, readLock } from "./pack-locks.ts";
import {
  archetypesPart,
  packByteLimit,
  packsPart,
  referenceOfName,
  jsonNamesIn,
  namesIn,
  privateJson,
  refuse,
  rootProblem,
  activeVersions,
} from "./private-parts.ts";
import type { FolderPart, PrivateJson } from "./private-parts.ts";

export type NextPlan = {
  readonly from: PackReference;
  readonly to: PackReference;
  readonly packFiles: readonly NextVersion[];
  readonly archetypeFiles: readonly NextVersion[];
  readonly notChecked: readonly string[];
  readonly source: SourceVersion;
  readonly alreadyThere: AlreadyThere | null;
  readonly leftBehind: readonly string[];
  readonly fingerprint: string;
};

type AlreadyThere = {
  readonly sha256: string;
  readonly differs: boolean;
  readonly locked: boolean;
};

type UsableFile = Extract<PrivateJson["read"], { readonly ok: true }>["value"];

const encoder = new TextEncoder();
const planAgain = "then run pack next plan again.";

function nextFileFor(input: {
  readonly folder: string;
  readonly part: FolderPart;
  readonly from: PackReference;
  readonly file: UsableFile;
  readonly fileNames: readonly string[];
  readonly builtIn: Iterable<PackReference>;
  readonly changes: Readonly<Record<string, unknown>>;
}): Parsed<NextVersion> {
  const { part, from, file } = input;
  const { name } = packIdentityOf(from);
  const locked = lockedNamesIn(input.folder, part);
  if (!locked.ok) return locked;
  const to = freeReferenceFor(
    name,
    [...input.fileNames, ...locked.value],
    input.builtIn,
  );
  if (to === undefined)
    return refuse(
      `${from} has no next version: a file there already has the highest number`,
      "Give it another name.",
    );
  const text = jsonTextWith(
    file.raw,
    { ...input.changes, version: packIdentityOf(to).version },
    packByteLimit,
  );
  return encoder.encode(text).length > packByteLimit
    ? refuse(
        `${to} would be larger than ${String(packByteLimit / 1024)} KiB, which cannot be read back`,
        `Make ${from} smaller, ${planAgain}`,
      )
    : {
        ok: true,
        value: {
          part,
          from,
          to,
          fromSha256: file.sha256,
          text,
          mode: file.mode,
        },
      };
}

function usablePack(
  folder: string,
  reference: PackReference,
): Parsed<UsableFile> {
  const { read } = privateJson(folder, packsPart, `${reference}.json`);
  if (!read.ok) return refuse(read.cause, `Mend that file, ${planAgain}`);
  return parseMemePack(read.value.raw).ok
    ? read
    : refuse(
        `Private Pack ${reference} does not follow the Pack format`,
        `Run archetype list to see what is wrong with it, mend that file, ${planAgain}`,
      );
}

function renamedCopyProblem(
  part: FolderPart,
  reference: PackReference,
  jsonNames: readonly string[],
): Refused | null {
  const { name } = packIdentityOf(reference);
  const renamed = jsonNames.find(
    (each) =>
      each.toLowerCase().startsWith(`${name}@`) &&
      referenceOfName(each) === null,
  );
  return renamed === undefined
    ? null
    : refuse(
        `The ${part} folder holds ${JSON.stringify(renamed)}, which is not named name@version.json. It may be a copy that a sync program renamed, and it may hold your edits`,
        `Compare it with the others, give the one to keep a name such as ${reference}.json, move the other out of the ${part} folder, ${planAgain}`,
      );
}

function sameApartFromVersion(one: UsableFile, other: UsableFile): boolean {
  const [first, second] = [one, other].map(({ raw }) =>
    jsonTextWith(raw, { version: 0 }, packByteLimit),
  );
  return first === second;
}

function alreadyThereFor(
  folder: string,
  first: UsableFile,
  newer: PackReference,
  builtIn: ReadonlySet<PackReference>,
): Parsed<AlreadyThere> {
  if (builtIn.has(newer))
    return refuse(
      `Private Pack ${newer} has the same name and version as a built-in Pack`,
      `Give the private Pack another name, ${planAgain}`,
    );
  const usable = usablePack(folder, newer);
  if (!usable.ok) return usable;
  const nextTarget = { part: packsPart, reference: newer } as const;
  const lock = readLock(folder, nextTarget);
  if (lock.kind === "damaged") return damagedLock(folder, nextTarget);
  return {
    ok: true,
    value: {
      sha256: usable.value.sha256,
      locked: lock.kind === "locked",
      differs: !sameApartFromVersion(first, usable.value),
    },
  };
}

type PackChoice = {
  readonly to: PackReference;
  readonly files: readonly NextVersion[];
  readonly source: SourceVersion;
  readonly alreadyThere: AlreadyThere | null;
  readonly leftBehind: readonly string[];
};

function partialNamesIn(
  folder: string,
  part: FolderPart,
  jsonNames: readonly string[],
  fileNames: readonly string[],
): readonly string[] {
  return jsonNames.filter((each) =>
    isPartialWrite(folder, part, each, fileNames),
  );
}

function packChoice(
  folder: string,
  from: PackReference,
  builtIn: ReadonlySet<PackReference>,
): Parsed<PackChoice> {
  if (builtIn.has(from))
    return refuse(
      `Pack ${from} is built in, and only a private Pack can have a next version`,
      "Copy what you need into a private Pack with another name.",
    );
  const listed = allNamesIn(folder, packsPart);
  if (!listed.ok) return listed;
  const fileNames = listed.value;
  const { name, version } = packIdentityOf(from);
  const jsonNames = jsonNamesIn(fileNames);
  const inUse = activeVersions(packsPart, jsonNames);
  if (!inUse.ok) return inUse;
  const { references } = inUse.value;
  const renamed = renamedCopyProblem(packsPart, from, jsonNames);
  if (renamed !== null) return renamed;
  if (!references.includes(from))
    return refuse(
      `The private folder holds no Pack ${from}`,
      `Name one it holds${references.length === 0 ? "; it holds none yet" : `: ${references.join(", ")}`}.`,
    );
  const file = usablePack(folder, from);
  if (!file.ok) return file;
  const source = {
    part: packsPart,
    from,
    fromSha256: file.value.sha256,
  } as const;
  const higher = versionsOf(name, references).filter(
    (each) => packIdentityOf(each).version > version,
  );
  const partial = partialNamesIn(
    folder,
    packsPart,
    higher.map((each) => `${each}.json`),
    fileNames,
  );
  const leftBehind = partial.map((each) => join(packsPart, each));
  const newer = higher.find((each) => !partial.includes(`${each}.json`));
  if (newer !== undefined) {
    const there = alreadyThereFor(folder, file.value, newer, builtIn);
    if (!there.ok) return there;
    return {
      ok: true,
      value: {
        to: newer,
        files: [],
        source,
        alreadyThere: there.value,
        leftBehind,
      },
    };
  }
  const next = nextFileFor({
    folder,
    part: packsPart,
    from,
    file: file.value,
    fileNames,
    builtIn,
    changes: {},
  });
  return next.ok
    ? {
        ok: true,
        value: {
          to: next.value.to,
          files: [next.value],
          source,
          alreadyThere: null,
          leftBehind,
        },
      }
    : next;
}

function waitingProblem(
  folder: string,
  inUse: readonly string[],
  fileNames: readonly string[],
): Refused | null {
  const waiting = inUse.find((each) => !fileNames.includes(each));
  if (waiting === undefined) return null;
  const { read } = privateJson(folder, archetypesPart, waiting);
  return read.ok
    ? null
    : refuse(read.cause, `Download it in Finder, ${planAgain}`);
}

type ArchetypeChoice = {
  readonly files: readonly NextVersion[];
  readonly notChecked: readonly string[];
  readonly leftBehind: readonly string[];
};

function archetypeChoice(
  folder: string,
  pack: PackReference,
  nextPack: PackReference,
): Parsed<ArchetypeChoice> {
  const listed = allNamesIn(folder, archetypesPart);
  if (!listed.ok) return listed;
  const fileNames = listed.value;
  const jsonNames = jsonNamesIn(fileNames);
  const partial = partialNamesIn(folder, archetypesPart, jsonNames, fileNames);
  const whole = jsonNames.filter((each) => !partial.includes(each));
  const inUse = activeVersions(archetypesPart, whole);
  if (!inUse.ok) return inUse;
  const waiting = waitingProblem(folder, inUse.value.fileNames, fileNames);
  if (waiting !== null) return waiting;
  const files: NextVersion[] = [];
  const notChecked: string[] = [];
  for (const fileName of inUse.value.fileNames) {
    const { reference, read } = privateJson(folder, archetypesPart, fileName);
    const parsed = read.ok ? parseArchetype(read.value.raw) : read;
    if (reference === null || !read.ok || !parsed.ok) {
      notChecked.push(fileName);
      continue;
    }
    const { packs } = parsed.value;
    if (!packs.includes(pack)) continue;
    const renamed = renamedCopyProblem(archetypesPart, reference, jsonNames);
    if (renamed !== null) return renamed;
    const next = nextFileFor({
      folder,
      part: archetypesPart,
      from: reference,
      file: read.value,
      fileNames,
      builtIn: [],
      changes: {
        packs: packs.map((named) => (named === pack ? nextPack : named)),
      },
    });
    if (!next.ok) return next;
    files.push(next.value);
  }
  return {
    ok: true,
    value: {
      files,
      notChecked: notChecked.toSorted(),
      leftBehind: partial.map((each) => join(archetypesPart, each)),
    },
  };
}

export function nextPlanFor(
  folder: string,
  from: PackReference,
  builtIn: ReadonlySet<PackReference>,
): Parsed<NextPlan> {
  const problem = rootProblem(folder);
  if (problem !== null) return problem;
  for (const part of [packsPart, archetypesPart] as const) {
    const listed = namesIn(folder, part);
    if (!listed.ok) return listed;
  }
  const pack = packChoice(folder, from, builtIn);
  if (!pack.ok) return pack;
  const { to, files: packFiles, source, alreadyThere } = pack.value;
  const archetypes = archetypeChoice(folder, from, to);
  if (!archetypes.ok) return archetypes;
  const { files: archetypeFiles, notChecked } = archetypes.value;
  const planned = {
    from,
    to,
    packFiles,
    archetypeFiles,
    notChecked,
    source,
    alreadyThere,
    leftBehind: [...pack.value.leftBehind, ...archetypes.value.leftBehind],
  };
  return {
    ok: true,
    value: {
      ...planned,
      fingerprint: sha256Of(encoder.encode(JSON.stringify([folder, planned]))),
    },
  };
}
