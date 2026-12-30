import { lstatSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import type { ArtifactKey } from "../artifact/rules.ts";
import { codeOf, removePlainPath } from "../shared/remove-path.ts";
import type { ReactionSlot } from "./rules.ts";

const slots: readonly ReactionSlot[] = ["sender", "recipient", "running-gag"];
const reactionsSubfolder = "reactions";

function reactionPathsFor(
  privateFolder: string,
  artifact: ArtifactKey,
): readonly { readonly slot: ReactionSlot; readonly path: string }[] {
  return slots.map((slot) => ({
    slot,
    path: join(
      privateFolder,
      reactionsSubfolder,
      `${artifact.text}.${slot}.json`,
    ),
  }));
}

type FolderCheck =
  | { readonly kind: "missing" }
  | { readonly kind: "ready"; readonly folder: string }
  | {
      readonly kind: "refused";
      readonly path: string;
      readonly reason: string;
    };

function checkReactionsRoot(privateFolder: string | null): FolderCheck {
  if (privateFolder === null) return { kind: "missing" };
  let realPrivate: string;
  try {
    const rootStat = statSync(privateFolder);
    if (!rootStat.isDirectory())
      return {
        kind: "refused",
        path: privateFolder,
        reason: `${privateFolder} is not a folder`,
      };
    realPrivate = realpathSync(privateFolder);
  } catch (error) {
    const code = codeOf(error);
    if (code === "ENOENT" || code === "ENOTDIR")
      return {
        kind: "refused",
        path: privateFolder,
        reason: `The private folder ${privateFolder} is missing, so its Reactions cannot be looked for. Bring that folder back, then run this command again.`,
      };
    return {
      kind: "refused",
      path: privateFolder,
      reason: `${privateFolder} cannot be checked (${code ?? "error"})`,
    };
  }
  const reactionsFolder = join(realPrivate, reactionsSubfolder);
  try {
    const subStat = lstatSync(reactionsFolder);
    if (subStat.isSymbolicLink())
      return {
        kind: "refused",
        path: reactionsFolder,
        reason: `${reactionsFolder} is a symbolic link and was not followed`,
      };
    if (!subStat.isDirectory())
      return {
        kind: "refused",
        path: reactionsFolder,
        reason: `${reactionsFolder} is not a folder`,
      };
    return { kind: "ready", folder: reactionsFolder };
  } catch (error) {
    const code = codeOf(error);
    if (code === "ENOENT") return { kind: "missing" };
    return {
      kind: "refused",
      path: reactionsFolder,
      reason: `${reactionsFolder} cannot be checked (${code ?? "error"})`,
    };
  }
}

type ReactionPathsList =
  | {
      readonly ok: true;
      readonly entries: readonly {
        readonly slot: ReactionSlot;
        readonly path: string;
      }[];
    }
  | { readonly ok: false; readonly path: string; readonly reason: string };

export function listReactionPaths(
  privateFolder: string | null,
  artifact: ArtifactKey,
): ReactionPathsList {
  const folder = checkReactionsRoot(privateFolder);
  if (folder.kind === "missing") return { ok: true, entries: [] };
  if (folder.kind === "refused")
    return { ok: false, path: folder.path, reason: folder.reason };
  if (privateFolder === null) return { ok: true, entries: [] };
  const entries: { readonly slot: ReactionSlot; readonly path: string }[] = [];
  for (const item of reactionPathsFor(privateFolder, artifact)) {
    try {
      const stat = lstatSync(item.path);
      if (stat.isSymbolicLink())
        return {
          ok: false,
          path: item.path,
          reason: `${item.path} is a symbolic link and was not followed`,
        };
      if (!stat.isFile())
        return {
          ok: false,
          path: item.path,
          reason: `${item.path} is not a plain file`,
        };
      entries.push(item);
    } catch (error) {
      const code = codeOf(error);
      if (code === "ENOENT") continue;
      return {
        ok: false,
        path: item.path,
        reason: `${item.path} cannot be checked (${code ?? "error"})`,
      };
    }
  }
  return { ok: true, entries };
}

type ReactionRemoveResult =
  | { readonly ok: true; readonly paths: readonly string[] }
  | {
      readonly ok: false;
      readonly path: string;
      readonly cause: string;
      readonly repair: string;
    };

function namesInFolder(
  folder: string,
):
  | { readonly ok: true; readonly names: readonly string[] }
  | Extract<ReactionRemoveResult, { readonly ok: false }> {
  try {
    return { ok: true, names: readdirSync(folder).toSorted() };
  } catch (error) {
    const code = codeOf(error);
    if (code === "ENOENT") return { ok: true, names: [] };
    return {
      ok: false,
      path: folder,
      cause: `Could not list ${folder} (${code ?? "error"})`,
      repair: `Check permissions on ${folder}, then run the same meme remove command again.`,
    };
  }
}

export function removeReactionPaths(
  privateFolder: string | null,
  artifact: ArtifactKey,
): ReactionRemoveResult {
  const folder = checkReactionsRoot(privateFolder);
  if (folder.kind === "missing" || privateFolder === null)
    return { ok: true, paths: [] };
  if (folder.kind === "refused")
    return {
      ok: false,
      path: folder.path,
      cause: folder.reason,
      repair: `Inspect ${folder.path} by hand, then run the same meme remove command again.`,
    };
  const listed = namesInFolder(folder.folder);
  if (!listed.ok) return listed;
  const removed: string[] = [];
  for (const item of reactionPathsFor(privateFolder, artifact)) {
    const partialPrefix = `.${basename(item.path)}.tmp-`;
    const partialPaths = listed.names
      .filter((entry) => entry.startsWith(partialPrefix))
      .map((entry) => join(folder.folder, entry));
    for (const path of [item.path, ...partialPaths]) {
      const answer = removePlainPath(path);
      if (!answer.ok) return answer;
      if (answer.changed) removed.push(path);
    }
  }
  return { ok: true, paths: removed };
}

export function isReactionPathsMissing(
  privateFolder: string | null,
  artifact: ArtifactKey,
): boolean {
  const listed = listReactionPaths(privateFolder, artifact);
  return listed.ok && listed.entries.length === 0;
}
