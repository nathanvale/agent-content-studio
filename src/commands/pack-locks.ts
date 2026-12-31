import { lstatSync, mkdirSync } from "node:fs";
import { basename, join } from "node:path";
import { writeRootedFile } from "agent-cli-kernel/rooted-file";
import { freeReferenceFor, packIdentityOf } from "../pack/next-version.ts";
import {
  fieldOf,
  packSha256Of,
  sha256TextOf,
  unknownFieldOf,
} from "../pack/rules.ts";
import type { PackReference, Parsed, Refused } from "../pack/rules.ts";
import { codeOf } from "../shared/remove-path.ts";
import { readBytes } from "../shared/read-bytes.ts";
import { hasKeyProblem } from "../shared/json-keys.ts";
import { decodeStrict, parseStrictJson } from "../shared/strict-text.ts";
import {
  allNamesIn,
  partialWriteOf,
  whyNotWritten,
} from "./pack-next-write.ts";
import { packByteLimit, packsPart, refuse } from "./private-parts.ts";
import type { FolderPart } from "./private-parts.ts";

export type LockTarget = {
  readonly part: FolderPart;
  readonly reference: PackReference;
  readonly sha256: string;
};

type LockRead =
  | { readonly kind: "none" }
  | { readonly kind: "locked"; readonly sha256: string }
  | { readonly kind: "damaged" };

const lockedFolder = "locked";
const lockFormat = 1;
const lockFields = ["lockFormat", "part", "reference", "sha256"];

function nounOf(part: FolderPart): "Pack" | "Archetype" {
  return part === packsPart ? "Pack" : "Archetype";
}

function lockNameOf({
  part,
  reference,
}: Pick<LockTarget, "part" | "reference">): string {
  return join(lockedFolder, `${part}.${reference}.json`);
}

function lockFolderProblem(folder: string): Refused | null {
  try {
    const found = lstatSync(join(folder, lockedFolder), {
      throwIfNoEntry: false,
    });
    return found === undefined || found.isDirectory()
      ? null
      : refuse(
          `${lockedFolder} in the private folder is a link or a file, and the lock records need a real folder of that name`,
          `Move it out of the private folder. If it is a link, put the folder it points to in its place.`,
        );
  } catch (error) {
    return refuse(
      `The private folder cannot be opened (${codeOf(error) ?? "error"})`,
      `Check that your user can read and open it.`,
    );
  }
}

function isInCloud(
  folder: string,
  target: Pick<LockTarget, "part" | "reference">,
): boolean {
  const name = `.${target.part}.${target.reference}.json.icloud`;
  return (
    lstatSync(join(folder, lockedFolder, name), { throwIfNoEntry: false }) !==
    undefined
  );
}

export function lockedNamesIn(
  folder: string,
  part: FolderPart,
): Parsed<readonly string[]> {
  const problem = lockFolderProblem(folder);
  if (problem !== null) return problem;
  const names = allNamesIn(folder, lockedFolder);
  return names.ok
    ? {
        ok: true,
        value: names.value
          .map((name) => name.replace(/^\.+/, ""))
          .filter((name) => name.startsWith(`${part}.`))
          .map((name) => name.slice(part.length + 1)),
      }
    : names;
}

function leftBehindIn(
  folder: string,
  target: Pick<LockTarget, "part" | "reference">,
): string | undefined {
  const name = basename(lockNameOf(target));
  const names = allNamesIn(folder, lockedFolder);
  return names.ok
    ? partialWriteOf(folder, lockedFolder, name, names.value)
    : undefined;
}

export function readLock(
  folder: string,
  target: Pick<LockTarget, "part" | "reference">,
): LockRead {
  if (lockFolderProblem(folder) !== null) return { kind: "damaged" };
  const read = readBytes(folder, lockNameOf(target), packByteLimit);
  if (read.kind === "missing")
    return isInCloud(folder, target) ? { kind: "damaged" } : { kind: "none" };
  if (read.kind !== "read") return { kind: "damaged" };
  const json = parseStrictJson(read.bytes);
  const decoded = decodeStrict(read.bytes);
  if (
    json.kind !== "ok" ||
    decoded.kind !== "ok" ||
    hasKeyProblem(decoded.text)
  )
    return { kind: "damaged" };
  const sha256 = sha256TextOf(fieldOf(json.value, "sha256"));
  return sha256 !== undefined &&
    fieldOf(json.value, "lockFormat") === lockFormat &&
    fieldOf(json.value, "part") === target.part &&
    fieldOf(json.value, "reference") === target.reference &&
    unknownFieldOf(json.value, lockFields) === undefined
    ? { kind: "locked", sha256 }
    : { kind: "damaged" };
}

export function damagedLock(
  folder: string,
  target: Pick<LockTarget, "part" | "reference">,
): Refused {
  const problem = lockFolderProblem(folder);
  if (problem !== null) return problem;
  const leftBehind = leftBehindIn(folder, target);
  return refuse(
    `The lock record of private ${nounOf(target.part)} ${target.reference} is damaged or cannot be read`,
    leftBehind === undefined
      ? `Restore ${lockNameOf(target)} in the private folder from a backup, or let iCloud download it, and check that your user can read it. With no backup, move that one file out of the private folder: its lock is then forgotten, and the next final picture that used this version locks it again.`
      : `A run was stopped while it saved that record, and the record is whole. Remove only its hidden leftover, ${join(lockedFolder, leftBehind)}, from the private folder.`,
  );
}

function archetypeNamesUsed(
  folder: string,
  part: FolderPart,
): readonly string[] | undefined {
  const saved = allNamesIn(folder, part);
  const locked = lockedNamesIn(folder, part);
  return saved.ok && locked.ok ? [...saved.value, ...locked.value] : undefined;
}

export function nextRepair(
  folder: string,
  { part, reference }: Pick<LockTarget, "part" | "reference">,
): string {
  if (part === packsPart)
    return `run pack next plan ${reference}, then the yesCommand it shows`;
  const { name } = packIdentityOf(reference);
  const names = archetypeNamesUsed(folder, part);
  const next =
    names === undefined ? undefined : freeReferenceFor(name, names, []);
  return next === undefined
    ? "save it under another name"
    : `save a copy beside it as ${next}.json, with version ${String(packIdentityOf(next).version)} in it`;
}

export type LockCheck = "refuse" | "allow";

export function lockProblemFor(
  folder: string,
  target: LockTarget,
  lockCheck: LockCheck,
): Refused | null {
  const lock = readLock(folder, target);
  switch (lock.kind) {
    case "none":
      return null;
    case "damaged":
      return damagedLock(folder, target);
    case "locked":
      return lock.sha256 === target.sha256 || lockCheck === "allow"
        ? null
        : {
            ok: false,
            cause: `Private ${nounOf(target.part)} ${target.reference} was edited after a final meme used it, and a used version never changes`,
            repair: `To keep the edit, ${nextRepair(folder, target)}.`,
          };
    default: {
      const unhandled: never = lock;
      return unhandled;
    }
  }
}

function ensureLockedFolder(folder: string): void {
  try {
    mkdirSync(join(folder, lockedFolder), { mode: 0o700 });
  } catch (error) {
    if (codeOf(error) !== "EEXIST")
      throw new Error(
        `the ${lockedFolder} folder in the private folder could not be made (${codeOf(error) ?? "error"}). Check that your user can write in the private folder`,
        { cause: error },
      );
  }
}

export function keepLock(folder: string, target: LockTarget): void {
  let reason = "its lock record cannot be read";
  if (readLock(folder, target).kind === "none") {
    ensureLockedFolder(folder);
    const { part, reference, sha256 } = target;
    const written = writeRootedFile(
      folder,
      lockNameOf(target),
      new TextEncoder().encode(
        `${JSON.stringify({ lockFormat, part, reference, sha256 }, null, 2)}\n`,
      ),
      { mode: 0o600, createOnly: true },
    );
    if (written.kind !== "written") reason = whyNotWritten(written);
  }
  if (readLock(folder, target).kind !== "locked")
    throw new Error(
      `${target.reference} could not be locked (${reason}), so the picture is still a Preview. Check that your user can write in the ${lockedFolder} folder in the private folder`,
    );
}

export function sha256InFolder(
  folder: string,
  { part, reference }: Pick<LockTarget, "part" | "reference">,
): string | null {
  const read = readBytes(
    folder,
    join(part, `${reference}.json`),
    packByteLimit,
  );
  if (read.kind === "missing") return null;
  const json = read.kind === "read" ? parseStrictJson(read.bytes) : null;
  return json?.kind === "ok" ? packSha256Of(json.value) : "unreadable";
}
