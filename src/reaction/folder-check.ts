import { accessSync, constants, lstatSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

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

export function reactionFolderBlock(
  privateFolder: string,
): ReactionFolderBlock | null {
  for (const folder of foldersDownTo(dirname(privateFolder))) {
    const block = folderBlock(folder, "open");
    if (block !== null)
      return block.kind === "missing"
        ? { kind: "missing", path: privateFolder }
        : block;
  }
  const own = folderBlock(privateFolder, "all");
  if (own !== null) return own;
  const reactions = folderBlock(join(privateFolder, reactionsFolder), "all");
  return reactions?.kind === "no-permission" ? reactions : null;
}
