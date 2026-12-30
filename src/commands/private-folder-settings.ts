import { realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { codeOf } from "../reaction/folder-check.ts";
import type { ReactionFolderBlock } from "../reaction/folder-check.ts";
import {
  isPathInFolder,
  privateFolderExample,
  privateFolderInCheckoutRefusal,
  resolvePrivateFolderSetting,
} from "../settings/private-folder.ts";
import type { PrivateFolderSetting } from "../settings/private-folder.ts";
import { settingsLayerFrom } from "./keep-settings.ts";
import type { CauseRefused } from "./preflight.ts";

const privateFolderWords = {
  example: privateFolderExample,
  rerun: "this command again",
} as const;

function realPathOrAncestor(
  target: string,
):
  | { readonly kind: "resolved"; readonly realPath: string }
  | { readonly kind: "unreadable" } {
  let current = target;
  for (;;) {
    try {
      return { kind: "resolved", realPath: realpathSync(current) };
    } catch (error) {
      const code = codeOf(error);
      if (code !== "ENOENT" && code !== "ENOTDIR")
        return { kind: "unreadable" };
      const parent = dirname(current);
      if (parent === current) return { kind: "unreadable" };
      current = parent;
    }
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
  const candidate = realPathOrAncestor(resolved.path);
  if (
    candidate.kind === "resolved" &&
    isPathInFolder(candidate.realPath, realCheckout)
  )
    return privateFolderInCheckoutRefusal(layer.value.where);
  return resolved;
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
