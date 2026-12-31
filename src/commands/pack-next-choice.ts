import { parseArchetype } from "../archetype/rules.ts";
import { sha256Of } from "../keep/rules.ts";
import {
  freeReferenceFor,
  jsonTextWith,
  packIdentityOf,
  versionsOf,
} from "../pack/next-version.ts";
import { parseMemePack } from "../pack/rules.ts";
import type { PackReference, Parsed } from "../pack/rules.ts";
import { allNamesIn, isPartialWrite, jsonNamesIn } from "./pack-next-write.ts";
import type { NextVersion } from "./pack-next-write.ts";
import { privatePacksIn } from "./private-packs.ts";
import {
  archetypesPart,
  packByteLimit,
  packCountLimit,
  packsPart,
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
  readonly fingerprint: string;
};

type UsableFile = Extract<PrivateJson["read"], { readonly ok: true }>["value"];

const encoder = new TextEncoder();
const planAgain = "then run pack next plan again.";

function nextFileFor(input: {
  readonly part: FolderPart;
  readonly from: PackReference;
  readonly file: UsableFile;
  readonly fileNames: readonly string[];
  readonly builtIn: Iterable<PackReference>;
  readonly changes: Readonly<Record<string, unknown>>;
}): Parsed<NextVersion> {
  const { part, from, file } = input;
  const { name } = packIdentityOf(from);
  const to = freeReferenceFor(name, input.fileNames, input.builtIn);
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

type PackChoice = {
  readonly to: PackReference;
  readonly files: readonly NextVersion[];
};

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
  const known = new Set(references.map((each) => `${each}.json`));
  const renamed = jsonNames.find(
    (each) => each.toLowerCase().startsWith(`${name}@`) && !known.has(each),
  );
  if (renamed !== undefined)
    return refuse(
      `The packs folder holds ${JSON.stringify(renamed)}, which is not named name@version.json. It may be a copy that a sync program renamed, and it may hold your edits`,
      `Compare it with the others, give the one to keep a name such as ${from}.json, move the other out of the packs folder, ${planAgain}`,
    );
  if (!references.includes(from))
    return refuse(
      `The private folder holds no Pack ${from}`,
      `Name one it holds${references.length === 0 ? "; it holds none yet" : `: ${references.join(", ")}`}.`,
    );
  const file = usablePack(folder, from);
  if (!file.ok) return file;
  const newer = versionsOf(name, references).find(
    (each) =>
      packIdentityOf(each).version > version &&
      !isPartialWrite(folder, packsPart, `${each}.json`, fileNames),
  );
  if (newer !== undefined) {
    const usable = usablePack(folder, newer);
    return usable.ok ? { ok: true, value: { to: newer, files: [] } } : usable;
  }
  const next = nextFileFor({
    part: packsPart,
    from,
    file: file.value,
    fileNames,
    builtIn,
    changes: {},
  });
  return next.ok
    ? { ok: true, value: { to: next.value.to, files: [next.value] } }
    : next;
}

type ArchetypeChoice = {
  readonly files: readonly NextVersion[];
  readonly notChecked: readonly string[];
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
  const whole = jsonNames.filter(
    (each) => !isPartialWrite(folder, archetypesPart, each, fileNames),
  );
  const inUse = activeVersions(archetypesPart, whole);
  if (!inUse.ok) return inUse;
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
    const next = nextFileFor({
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
  return { ok: true, value: { files, notChecked: notChecked.toSorted() } };
}

export function nextPlanFor(
  folder: string,
  from: PackReference,
  builtIn: ReadonlySet<PackReference>,
): Parsed<NextPlan> {
  const problem = rootProblem(folder);
  if (problem !== null) return problem;
  const now = privatePacksIn(folder);
  if (!now.ok) return now;
  const pack = packChoice(folder, from, builtIn);
  if (!pack.ok) return pack;
  const { to, files: packFiles } = pack.value;
  if (now.value.packs.fileNames.length + packFiles.length > packCountLimit)
    return refuse(
      `The packs folder would hold more than ${String(packCountLimit)} JSON files, not counting older versions`,
      `Move the ones you no longer use out of it, ${planAgain}`,
    );
  const archetypes = archetypeChoice(folder, from, to);
  if (!archetypes.ok) return archetypes;
  const { files: archetypeFiles, notChecked } = archetypes.value;
  const planned = { from, to, packFiles, archetypeFiles, notChecked };
  return {
    ok: true,
    value: {
      ...planned,
      fingerprint: sha256Of(encoder.encode(JSON.stringify([folder, planned]))),
    },
  };
}
