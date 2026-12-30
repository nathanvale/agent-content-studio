import { lstatSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { codeOf, reactionsFolder } from "../reaction/folder-check.ts";
import type { ReactionFolderBlock } from "../reaction/folder-check.ts";
import {
  isPathInFolder,
  privateFolderExample,
  privateFolderInCheckoutRefusal,
  privateFolderInCopyRefusal,
  privateFolderUnreadableRefusal,
  reactionsInCheckoutRefusal,
  resolvePrivateFolderSetting,
} from "../settings/private-folder.ts";
import type { PrivateFolderSetting } from "../settings/private-folder.ts";
import { fieldOf } from "../pack/rules.ts";
import { parseStrictJson } from "../shared/strict-text.ts";
import { readBytes } from "../shared/read-bytes.ts";
import { settingsLayerFrom } from "./keep-settings.ts";
import type { CauseRefused } from "./preflight.ts";

const repositoryNames: ReadonlySet<unknown> = new Set([
  "agent-content-studio",
  "agent-notebook",
]);
const repositoryNameText = /"name"\s*:\s*"agent-(?:content-studio|notebook)"/u;
const packageFileLimitBytes = 1024 * 1024;

const privateFolderWords = {
  example: privateFolderExample,
  rerun: "this command again",
} as const;

function nearestRealPath(target: string): string {
  let current = target;
  for (;;) {
    try {
      return realpathSync(current);
    } catch (error) {
      const parent = dirname(current);
      if (parent === current) throw error;
      current = parent;
    }
  }
}

type CopyCheck = "copy" | "other" | "cannot-tell";

function mayBeThere(path: string): boolean {
  try {
    return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
  } catch (error) {
    const code = codeOf(error);
    return code !== "EACCES" && code !== "ENOTDIR";
  }
}

function namesRepository(bytes: Uint8Array): boolean {
  const parsed = parseStrictJson(bytes);
  return parsed.kind === "ok"
    ? repositoryNames.has(fieldOf(parsed.value, "name"))
    : repositoryNameText.test(Buffer.from(bytes).toString("latin1"));
}

function copyCheck(folder: string): CopyCheck {
  const read = readBytes(folder, "package.json", packageFileLimitBytes);
  if (read.kind === "read")
    return namesRepository(read.bytes) ? "copy" : "other";
  return read.kind !== "missing" && mayBeThere(join(folder, "package.json"))
    ? "cannot-tell"
    : "other";
}

function repositoryCopyRefusal(
  target: string,
  where: string,
): Extract<PrivateFolderSetting, { readonly status: "unusable" }> | null {
  let current = target;
  for (;;) {
    const check = copyCheck(current);
    if (check === "copy") return privateFolderInCopyRefusal(where, current);
    if (check === "cannot-tell")
      return privateFolderUnreadableRefusal(
        where,
        join(current, "package.json"),
      );
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

export function readPrivateFolderSetting(
  stateRoot: string,
  checkout: string,
): PrivateFolderSetting {
  const layer = settingsLayerFrom(stateRoot, privateFolderWords);
  if (!layer.ok)
    return {
      status: "unusable",
      where: join(stateRoot, "settings.json"),
      cause: layer.cause,
      repair: layer.repair,
    };
  const resolved = resolvePrivateFolderSetting(
    layer.value.settings,
    layer.value.where,
  );
  if (resolved.status !== "set") return resolved;
  const realCheckout = realpathSync(checkout);
  const { where } = layer.value;
  if (isPathInFolder(nearestRealPath(resolved.path), realCheckout))
    return privateFolderInCheckoutRefusal(where);
  const reactions = nearestRealPath(join(resolved.path, reactionsFolder));
  if (isPathInFolder(reactions, realCheckout))
    return reactionsInCheckoutRefusal(where);
  return repositoryCopyRefusal(reactions, where) ?? resolved;
}

export function privateFolderSettingRefusal(
  setting: Extract<
    PrivateFolderSetting,
    { readonly status: "not-set" | "unusable" }
  >,
): CauseRefused<"DOMAIN_REACTION_FOLDER"> {
  if (setting.status === "not-set")
    return {
      ok: false,
      causeCode: "DOMAIN_REACTION_FOLDER",
      message: `The user Layer at ${setting.where} has no private folder set, so nothing was recorded. Add ${privateFolderExample} to ${setting.where} pointing to an existing folder outside this repository, then run this command again.`,
    };
  return {
    ok: false,
    causeCode: "DOMAIN_REACTION_FOLDER",
    message: `${setting.cause}, so nothing was recorded. ${setting.repair}`,
  };
}

function blockWords(
  block: ReactionFolderBlock,
  where: string,
): { readonly cause: string; readonly repair: string } {
  const { path } = block;
  const choose = `point private-folder in ${where} at an existing folder outside this repository`;
  switch (block.kind) {
    case "missing":
      return {
        cause: `The private folder ${path} is missing`,
        repair: `Create that folder, or ${choose}`,
      };
    case "dead-link":
      return {
        cause: `${path} is a link to something that does not exist`,
        repair: `Remove or correct that link, or ${choose}`,
      };
    case "not-folder":
      return {
        cause: `${path} is not a folder`,
        repair: `Move that file away, or ${choose}`,
      };
    case "no-permission":
      return block.needs === "all"
        ? {
            cause: `Your user may not read, write and open the folder ${path} (EACCES)`,
            repair: `Give your user all three on that folder (mode 0700 does), or ${choose}`,
          }
        : {
            cause: `Your user may not open the folder ${path}, which leads to the private folder (EACCES)`,
            repair: `Give your user the right to open that folder (chmod u+x does), or ${choose}`,
          };
    case "refused":
      return {
        cause: `The folder ${path} cannot be used (${block.code})`,
        repair: `Check that folder and its disk, or ${choose}`,
      };
    default: {
      const unhandled: never = block;
      return unhandled;
    }
  }
}

export function folderBlockRefusal(
  block: ReactionFolderBlock,
  where: string,
): CauseRefused<"DOMAIN_REACTION_FOLDER"> {
  const { cause, repair } = blockWords(block, where);
  return {
    ok: false,
    causeCode: "DOMAIN_REACTION_FOLDER",
    message: `${cause}, so nothing was recorded. ${repair}, then run this command again.`,
  };
}
