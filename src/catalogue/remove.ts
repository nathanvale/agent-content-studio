import { lstatSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { codeOf, removePlainPath } from "../shared/remove-path.ts";
import type { ActiveRunRecord, LeftRunRecord } from "./run-record.ts";

type PathCheck =
  | { readonly kind: "present"; readonly path: string }
  | { readonly kind: "missing" }
  | {
      readonly kind: "refused";
      readonly path: string;
      readonly reason: string;
    };

type RemovePathResult =
  | { readonly ok: true; readonly paths: readonly string[] }
  | {
      readonly ok: false;
      readonly path: string;
      readonly cause: string;
      readonly repair: string;
    };

type FolderCheck =
  | { readonly kind: "ok" }
  | { readonly kind: "missing" }
  | {
      readonly kind: "refused";
      readonly path: string;
      readonly reason: string;
    };

function checkFolder(path: string, linkAllowed: boolean): FolderCheck {
  try {
    const stat = linkAllowed ? statSync(path) : lstatSync(path);
    if (stat.isSymbolicLink())
      return {
        kind: "refused",
        path,
        reason: `${path} is a symbolic link and was not followed`,
      };
    return stat.isDirectory()
      ? { kind: "ok" }
      : { kind: "refused", path, reason: `${path} is not a folder` };
  } catch (error) {
    const code = codeOf(error);
    return code === "ENOENT"
      ? { kind: "missing" }
      : {
          kind: "refused",
          path,
          reason: `${path} cannot be checked (${code ?? "error"})`,
        };
  }
}

function checkFolderChain(root: string, folder: string): FolderCheck {
  const rel = relative(root, folder);
  if (rel.startsWith("..") || rel.includes(`..${sep}`))
    return {
      kind: "refused",
      path: folder,
      reason: `${folder} is outside ${root}`,
    };
  const rootCheck = checkFolder(root, true);
  if (rootCheck.kind !== "ok") return rootCheck;
  let current = realpathSync(root);
  for (const segment of rel === "" ? [] : rel.split(sep)) {
    current = join(current, segment);
    const checked = checkFolder(current, false);
    if (checked.kind !== "ok") return checked;
  }
  return { kind: "ok" };
}

export function checkCataloguePath(root: string, path: string): PathCheck {
  const chain = checkFolderChain(root, dirname(path));
  if (chain.kind !== "ok") return chain;
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink())
      return {
        kind: "refused",
        path,
        reason: `${path} is a symbolic link and was not followed`,
      };
    if (!stat.isFile())
      return {
        kind: "refused",
        path,
        reason: `${path} is not a plain file`,
      };
    return { kind: "present", path };
  } catch (error) {
    const code = codeOf(error);
    if (code === "ENOENT") return { kind: "missing" };
    return {
      kind: "refused",
      path,
      reason: `${path} cannot be checked (${code ?? "error"})`,
    };
  }
}

const partialPrefixOf = (path: string) => `.${basename(path)}.tmp-`;

export function isPartialPathOf(path: string, candidate: string): boolean {
  return (
    dirname(candidate) === dirname(path) &&
    basename(candidate).startsWith(partialPrefixOf(path))
  );
}

export function listPartialPathsFor(
  root: string,
  path: string,
):
  | { readonly ok: true; readonly paths: readonly string[] }
  | { readonly ok: false; readonly path: string; readonly reason: string } {
  const folder = dirname(path);
  const chain = checkFolderChain(root, folder);
  if (chain.kind === "missing") return { ok: true, paths: [] };
  if (chain.kind === "refused")
    return { ok: false, path: chain.path, reason: chain.reason };
  const prefix = partialPrefixOf(path);
  try {
    const entries = readdirSync(folder).toSorted();
    const matches: string[] = [];
    for (const name of entries) {
      if (name.startsWith(prefix)) matches.push(join(folder, name));
    }
    return { ok: true, paths: matches };
  } catch (error) {
    const code = codeOf(error);
    if (code === "ENOENT") return { ok: true, paths: [] };
    return {
      ok: false,
      path: folder,
      reason: `${folder} cannot be listed (${code ?? "error"})`,
    };
  }
}

function unlinkOne(root: string, path: string): RemovePathResult {
  const checked = checkCataloguePath(root, path);
  if (checked.kind === "missing") return { ok: true, paths: [] };
  if (checked.kind === "refused")
    return {
      ok: false,
      path: checked.path,
      cause: checked.reason,
      repair: `Inspect ${checked.path} by hand, then run the same meme remove command again.`,
    };
  const answer = removePlainPath(path);
  if (!answer.ok) return answer;
  return { ok: true, paths: answer.changed ? [path] : [] };
}

export function removePartialPathsFor(
  root: string,
  path: string,
): RemovePathResult {
  const partials = listPartialPathsFor(root, path);
  if (!partials.ok)
    return {
      ok: false,
      path: partials.path,
      cause: partials.reason,
      repair: `Check permissions on ${partials.path}, then run the same meme remove command again.`,
    };
  const removed: string[] = [];
  for (const partial of partials.paths) {
    const answer = unlinkOne(root, partial);
    if (!answer.ok) return answer;
    removed.push(...answer.paths);
  }
  return { ok: true, paths: removed };
}

export function removeCataloguePath(
  root: string,
  path: string,
): RemovePathResult {
  const main = unlinkOne(root, path);
  if (!main.ok) return main;
  const partials = removePartialPathsFor(root, path);
  return partials.ok
    ? { ok: true, paths: [...main.paths, ...partials.paths] }
    : partials;
}

export function isCataloguePathMissing(root: string, path: string): boolean {
  const main = checkCataloguePath(root, path);
  if (main.kind !== "missing") return false;
  const temps = listPartialPathsFor(root, path);
  return temps.ok && temps.paths.length === 0;
}

export function leftRunRecordOf(record: ActiveRunRecord): LeftRunRecord {
  const { run, askedBy, spending } = record;
  if (spending === undefined) return { kind: "left", run, askedBy };
  if (spending.ending === null || spending.settleCost === null)
    throw new Error(
      `Run ${run.text} still has an open spending reservation and cannot shrink yet.`,
    );
  return {
    kind: "left",
    run,
    askedBy,
    spending: {
      order: spending.order,
      day: spending.day,
      month: spending.month,
      cost: spending.settleCost,
      ending: spending.ending,
    },
  };
}
