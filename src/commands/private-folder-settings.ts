import { realpathSync } from "node:fs";
import { dirname, join } from "node:path";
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

function codeOf(error: unknown): string | undefined {
  const code: unknown = Reflect.get(Object(error), "code");
  return typeof code === "string" ? code : undefined;
}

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
