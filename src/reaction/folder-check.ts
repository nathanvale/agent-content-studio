import {
  accessSync,
  constants,
  lstatSync,
  readlinkSync,
  realpathSync,
  statSync,
} from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";

export const reactionsFolder = "reactions";

export type ReactionFolderBlock =
  | { readonly kind: "missing"; readonly path: string }
  | { readonly kind: "dead-link"; readonly path: string }
  | { readonly kind: "not-folder"; readonly path: string }
  | {
      readonly kind: "no-permission";
      readonly path: string;
      readonly needs: "open" | "all";
    }
  | {
      readonly kind: "refused";
      readonly path: string;
      readonly code: string;
    };

export function codeOf(error: unknown): string | undefined {
  const code: unknown = Reflect.get(Object(error), "code");
  return typeof code === "string" ? code : undefined;
}

function foldersDownTo(path: string): readonly string[] {
  const parent = dirname(path);
  return parent === path ? [path] : [...foldersDownTo(parent), path];
}

function missingBlock(path: string): ReactionFolderBlock {
  try {
    lstatSync(path);
    return { kind: "dead-link", path };
  } catch (error) {
    const code = codeOf(error);
    return code === "ENOENT"
      ? { kind: "missing", path }
      : { kind: "refused", path, code: code ?? "error" };
  }
}

function folderBlock(
  path: string,
  needs: "open" | "all",
): ReactionFolderBlock | null {
  const { R_OK, W_OK, X_OK } = constants;
  try {
    if (!statSync(path).isDirectory()) return { kind: "not-folder", path };
    accessSync(path, needs === "all" ? R_OK | W_OK | X_OK : X_OK);
    return null;
  } catch (error) {
    const code = codeOf(error);
    if (code === "ENOENT") return missingBlock(path);
    return code === "EACCES"
      ? { kind: "no-permission", path, needs }
      : { kind: "refused", path, code: code ?? "error" };
  }
}

function isLink(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() === true;
}

function linkTarget(path: string): string | null {
  try {
    const target = readlinkSync(path).replace(/(?<=.)\/+$/u, "");
    return isAbsolute(target)
      ? target
      : `${realpathSync(dirname(path))}/${target}`;
  } catch (error) {
    if (codeOf(error) === "EACCES") return null;
    throw error;
  }
}

function blockBehindLink(
  block: ReactionFolderBlock,
  needs: "open" | "all",
): ReactionFolderBlock {
  if (block.kind !== "no-permission" || !isLink(block.path)) return block;
  const target = linkTarget(block.path);
  if (target === null) return block;
  const behind = firstBlock(target, needs);
  return behind?.kind === "no-permission" ? behind : block;
}

function firstBlock(
  path: string,
  needs: "open" | "all",
): ReactionFolderBlock | null {
  for (const folder of foldersDownTo(path)) {
    const folderNeeds = folder === path ? needs : "open";
    const block = folderBlock(folder, folderNeeds);
    if (block !== null) return blockBehindLink(block, folderNeeds);
  }
  return null;
}

export function reactionFolderBlock(
  privateFolder: string,
): ReactionFolderBlock | null {
  const folder = resolve(privateFolder);
  const block = firstBlock(folder, "all");
  if (block !== null)
    return block.kind === "missing" ? { ...block, path: folder } : block;
  const reactionsPath = join(folder, reactionsFolder);
  if (isLink(reactionsPath)) return null;
  const reactions = folderBlock(reactionsPath, "all");
  return reactions?.kind === "missing" ? null : reactions;
}
