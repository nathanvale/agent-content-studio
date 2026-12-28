import { keepCheckEntriesOf } from "../keep/rules.ts";
import type {
  KeepCheckAnswer,
  KeepCheckEntry,
  KeepCheckTarget,
  KeepCopy,
} from "../keep/rules.ts";
import { sha256TextOf } from "../pack/rules.ts";
import {
  baseOf,
  findCopyFolder,
  listFolderEntries,
  parentOf,
  readDriveItem,
} from "./keep-read.ts";
import type { DriveFolderEntries, DriveRead } from "./keep-read.ts";

const manifestPath = "manifest-sha256.txt";
const unchangedRepair =
  "Nothing in Drive was changed. Run keep check to inspect saved copies.";

function folderPathsFor(entries: readonly KeepCheckEntry[]): readonly string[] {
  const seen = new Set<string>([""]);
  for (const entry of entries) {
    let current = parentOf(entry.path);
    while (current !== "" && !seen.has(current)) {
      seen.add(current);
      current = parentOf(current);
    }
  }
  return [...seen].toSorted((left, right) => {
    const depthLeft = left === "" ? 0 : left.split("/").length;
    const depthRight = right === "" ? 0 : right.split("/").length;
    return depthLeft !== depthRight
      ? depthLeft - depthRight
      : left < right
        ? -1
        : left > right
          ? 1
          : 0;
  });
}

function sortedUnique(paths: readonly string[]): readonly string[] {
  return [...new Set(paths)].toSorted();
}

type EntryCheckOutcome =
  | { readonly kind: "valid" }
  | { readonly kind: "missing" }
  | { readonly kind: "changed" }
  | { readonly kind: "in-bin" }
  | {
      readonly kind: "not-checked";
      readonly cause: string;
      readonly repair: string;
    };

async function checkSingleEntry(
  reader: DriveRead,
  entry: KeepCheckEntry,
  children: DriveFolderEntries,
): Promise<EntryCheckOutcome> {
  const name = baseOf(entry.path);
  const live = children.live.filter(
    (item) => !item.folder && item.name === name,
  );
  if (live.length > 1) return { kind: "changed" };
  if (live.length === 0) {
    const binned = children.binned.filter(
      (item) => !item.folder && item.name === name,
    );
    return binned.length > 0 ? { kind: "in-bin" } : { kind: "missing" };
  }
  const [match] = live;
  if (match === undefined) return { kind: "missing" };
  const got = await readDriveItem(
    reader,
    match.id,
    "id,name,mimeType,sha256Checksum,md5Checksum,trashed",
  );
  if (got.kind === "missing") return { kind: "missing" };
  if (got.kind === "error")
    return { kind: "not-checked", cause: got.cause, repair: got.repair };
  if (got.item.trashed === true) return { kind: "in-bin" };
  if (got.item.sha256 !== undefined)
    return got.item.sha256 === entry.sha256
      ? { kind: "valid" }
      : { kind: "changed" };
  if (got.item.md5 !== undefined)
    return got.item.md5 === entry.md5 ? { kind: "valid" } : { kind: "changed" };
  return {
    kind: "not-checked",
    cause: `Drive gave no checksum for ${entry.path}`,
    repair: "Check the file in Drive by hand, then run keep check again.",
  };
}

type FolderStatus =
  | { readonly kind: "live"; readonly place: string }
  | { readonly kind: "missing" }
  | { readonly kind: "in-bin" }
  | { readonly kind: "changed" };

function resolveSubfolder(
  subName: string,
  children: DriveFolderEntries,
): FolderStatus {
  const live = children.live.filter(
    (item) => item.folder && item.name === subName,
  );
  if (live.length > 1) return { kind: "changed" };
  if (live[0] !== undefined) return { kind: "live", place: live[0].id };
  const binned = children.binned.filter(
    (item) => item.folder && item.name === subName,
  );
  return binned.length > 0 ? { kind: "in-bin" } : { kind: "missing" };
}

function combineFindings(
  place: string,
  changed: readonly string[],
  missing: readonly string[],
  inBin: readonly string[],
): KeepCheckAnswer {
  if (changed.length > 0)
    return { kind: "changed", place, paths: sortedUnique(changed) };
  if (missing.length > 0)
    return { kind: "missing", place, paths: sortedUnique(missing) };
  if (inBin.length > 0)
    return { kind: "in-bin", place, paths: sortedUnique(inBin) };
  return { kind: "valid", place };
}

type FindingBuckets = {
  readonly changed: string[];
  readonly missing: string[];
  readonly inBin: string[];
};

function recordMissingFolderEntries(
  status: Exclude<FolderStatus, { readonly kind: "live" }>,
  here: readonly KeepCheckEntry[],
  buckets: FindingBuckets,
): void {
  const bucket =
    status.kind === "changed"
      ? buckets.changed
      : status.kind === "in-bin"
        ? buckets.inBin
        : buckets.missing;
  for (const entry of here) bucket.push(entry.path);
}

async function checkFolderEntries(
  reader: DriveRead,
  bagPlace: string,
  here: readonly KeepCheckEntry[],
  children: DriveFolderEntries,
  buckets: FindingBuckets,
): Promise<KeepCheckAnswer | null> {
  for (const entry of here) {
    const outcome = await checkSingleEntry(reader, entry, children);
    if (outcome.kind === "not-checked")
      return {
        kind: "not-checked",
        place: bagPlace,
        cause: outcome.cause,
        repair: outcome.repair,
      };
    if (outcome.kind === "changed") buckets.changed.push(entry.path);
    else if (outcome.kind === "missing") buckets.missing.push(entry.path);
    else if (outcome.kind === "in-bin") buckets.inBin.push(entry.path);
  }
  return null;
}

async function verifyBagEntries(
  reader: DriveRead,
  bagPlace: string,
  entries: readonly KeepCheckEntry[],
): Promise<KeepCheckAnswer> {
  const folders = folderPathsFor(entries);
  const statuses = new Map<string, FolderStatus>([
    ["", { kind: "live", place: bagPlace }],
  ]);
  const buckets: FindingBuckets = { changed: [], missing: [], inBin: [] };
  for (const folder of folders) {
    const status = statuses.get(folder) ?? { kind: "missing" };
    const here = entries.filter((entry) => parentOf(entry.path) === folder);
    const childFolders = folders.filter(
      (candidate) => candidate !== "" && parentOf(candidate) === folder,
    );
    if (status.kind !== "live") {
      for (const child of childFolders) statuses.set(child, status);
      recordMissingFolderEntries(status, here, buckets);
      continue;
    }
    const listed = await listFolderEntries(reader, status.place);
    if (!listed.ok)
      return {
        kind: "not-checked",
        place: bagPlace,
        cause: listed.cause,
        repair: listed.repair,
      };
    for (const child of childFolders)
      statuses.set(child, resolveSubfolder(baseOf(child), listed.children));
    const aborted = await checkFolderEntries(
      reader,
      bagPlace,
      here,
      listed.children,
      buckets,
    );
    if (aborted !== null) return aborted;
  }
  return combineFindings(
    bagPlace,
    buckets.changed,
    buckets.missing,
    buckets.inBin,
  );
}

export async function checkDriveCopy(
  reader: DriveRead,
  target: KeepCheckTarget,
): Promise<KeepCheckAnswer> {
  if (sha256TextOf(target.contentHash) === undefined)
    return {
      kind: "not-checked",
      place: target.place ?? null,
      cause: `The Keep copy content hash ${JSON.stringify(target.contentHash)} is not a SHA-256 hex digest`,
      repair: "Check the local Artifact record, then run keep check again.",
    };
  const found = await findCopyFolder(reader, target.contentHash, target.place);
  switch (found.kind) {
    case "found":
      return verifyBagEntries(reader, found.bag.id, target.entries);
    case "missing":
      return { kind: "missing", place: found.place, paths: [] };
    case "in-bin":
      return { kind: "in-bin", place: found.place, paths: [] };
    case "changed":
      return { kind: "changed", place: found.place, paths: [] };
    case "not-checked":
      return found;
    default: {
      const unhandled: never = found;
      return unhandled;
    }
  }
}

type FinishedBagCheck =
  | { readonly kind: "absent" }
  | { readonly kind: "unfinished" }
  | { readonly kind: "kept"; readonly name: string; readonly place: string }
  | {
      readonly kind: "refused";
      readonly cause: string;
      readonly repair: string;
    };

function refusalForAnswer(
  contentHash: string,
  answer: Exclude<KeepCheckAnswer, { readonly kind: "valid" }>,
): FinishedBagCheck {
  switch (answer.kind) {
    case "missing":
      return {
        kind: "refused",
        cause:
          answer.paths.length > 0
            ? `The finished Keep copy ${contentHash} is missing ${answer.paths.join(", ")}`
            : `The finished Keep copy ${contentHash} is missing`,
        repair: unchangedRepair,
      };
    case "changed":
      return {
        kind: "refused",
        cause:
          answer.paths.length > 0
            ? `The finished Keep copy ${contentHash} has changed ${answer.paths.join(", ")}`
            : `The finished Keep copy ${contentHash} has changed`,
        repair: unchangedRepair,
      };
    case "in-bin":
      return {
        kind: "refused",
        cause:
          answer.paths.length > 0
            ? `The finished Keep copy ${contentHash} has ${answer.paths.join(", ")} in Drive's bin`
            : `The finished Keep copy ${contentHash} is in Drive's bin`,
        repair: unchangedRepair,
      };
    case "not-checked":
      return {
        kind: "refused",
        cause: answer.cause,
        repair: answer.repair,
      };
    default: {
      const unhandled: never = answer;
      return unhandled;
    }
  }
}

export async function checkFinishedCopy(
  reader: DriveRead,
  copy: KeepCopy,
): Promise<FinishedBagCheck> {
  const { contentHash } = copy;
  const found = await findCopyFolder(reader, contentHash);
  switch (found.kind) {
    case "missing":
      return { kind: "absent" };
    case "not-checked":
      return { kind: "refused", cause: found.cause, repair: found.repair };
    case "changed":
      return {
        kind: "refused",
        cause: `The Keep copy ${contentHash} is not a folder`,
        repair: unchangedRepair,
      };
    case "in-bin": {
      const inside = await listFolderEntries(reader, found.place);
      if (!inside.ok) return { kind: "refused", ...inside };
      const hasManifest =
        inside.children.live.some(
          (item) => !item.folder && item.name === manifestPath,
        ) ||
        inside.children.binned.some(
          (item) => !item.folder && item.name === manifestPath,
        );
      return hasManifest
        ? {
            kind: "refused",
            cause: `The finished Keep copy ${contentHash} is in Drive's bin`,
            repair: unchangedRepair,
          }
        : { kind: "absent" };
    }
    case "found": {
      const inside = await listFolderEntries(reader, found.bag.id);
      if (!inside.ok) return { kind: "refused", ...inside };
      const binnedManifest = inside.children.binned.some(
        (item) => !item.folder && item.name === manifestPath,
      );
      if (binnedManifest)
        return {
          kind: "refused",
          cause: `The finished Keep copy ${contentHash} has ${manifestPath} in Drive's bin`,
          repair: unchangedRepair,
        };
      const liveManifest = inside.children.live.some(
        (item) => !item.folder && item.name === manifestPath,
      );
      if (!liveManifest) return { kind: "unfinished" };
      const verified = await verifyBagEntries(
        reader,
        found.bag.id,
        keepCheckEntriesOf(copy),
      );
      return verified.kind === "valid"
        ? { kind: "kept", name: found.bag.name, place: found.bag.id }
        : refusalForAnswer(contentHash, verified);
    }
    default: {
      const unhandled: never = found;
      return unhandled;
    }
  }
}
