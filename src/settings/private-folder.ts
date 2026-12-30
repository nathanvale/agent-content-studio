import { plainTextOf } from "../lens/rules.ts";
import { fieldOf } from "../pack/rules.ts";

const privateFolderSetting = "private-folder";
export const privateFolderExample =
  '{ "private-folder": "/path/to/private-studio" }';
const privateFolderPathLimit = 1024;

export type PrivateFolderSetting =
  | { readonly status: "set"; readonly path: string }
  | { readonly status: "not-set"; readonly where: string }
  | {
      readonly status: "unusable";
      readonly where: string;
      readonly cause: string;
      readonly repair: string;
    };

function unusable(
  where: string,
  cause: string,
  repair: string,
): Extract<PrivateFolderSetting, { readonly status: "unusable" }> {
  return { status: "unusable", where, cause, repair };
}

function repairWithExample(where: string): string {
  return `Set ${privateFolderSetting} in ${where} to an existing absolute folder path outside this repository, such as ${privateFolderExample}, then run this command again.`;
}

export function resolvePrivateFolderSetting(
  userLayer: unknown,
  where: string,
): PrivateFolderSetting {
  const value = fieldOf(userLayer, privateFolderSetting);
  if (value === undefined) return { status: "not-set", where };
  const repair = repairWithExample(where);
  if (typeof value !== "string")
    return unusable(
      where,
      `The ${privateFolderSetting} Setting in ${where} is not text`,
      repair,
    );
  if (value.length === 0 || value.length > privateFolderPathLimit)
    return unusable(
      where,
      `The ${privateFolderSetting} Setting in ${where} must be 1 to ${String(privateFolderPathLimit)} characters`,
      repair,
    );
  if (!value.startsWith("/"))
    return unusable(
      where,
      value.startsWith("~")
        ? `The ${privateFolderSetting} Setting in ${where} must be an absolute path (~ is not expanded)`
        : `The ${privateFolderSetting} Setting in ${where} must be an absolute path`,
      repair,
    );
  if (plainTextOf(value, privateFolderPathLimit) === undefined)
    return unusable(
      where,
      `The ${privateFolderSetting} Setting in ${where} contains a control character`,
      repair,
    );
  if (value.split("/").includes(".."))
    return unusable(
      where,
      `The ${privateFolderSetting} Setting in ${where} must not contain a .. step`,
      repair,
    );
  return { status: "set", path: value };
}

export function isPathInFolder(candidate: string, parent: string): boolean {
  if (candidate === parent) return true;
  const prefix = parent.endsWith("/") ? parent : `${parent}/`;
  return candidate.startsWith(prefix);
}

export function privateFolderInCheckoutRefusal(
  where: string,
): Extract<PrivateFolderSetting, { readonly status: "unusable" }> {
  return unusable(
    where,
    `The ${privateFolderSetting} Setting in ${where} must be outside this tool's repository checkout`,
    repairWithExample(where),
  );
}

export function reactionsInCheckoutRefusal(
  where: string,
): Extract<PrivateFolderSetting, { readonly status: "unusable" }> {
  return unusable(
    where,
    `The ${privateFolderSetting} Setting in ${where} would save Reactions inside this tool's repository checkout`,
    repairWithExample(where),
  );
}

export function privateFolderInCopyRefusal(
  where: string,
  copy: string,
): Extract<PrivateFolderSetting, { readonly status: "unusable" }> {
  return unusable(
    where,
    `The ${privateFolderSetting} Setting in ${where} would save Reactions inside ${copy}, a copy of this tool's repository`,
    repairWithExample(where),
  );
}

export function privateFolderUnreadableRefusal(
  where: string,
  file: string,
): Extract<PrivateFolderSetting, { readonly status: "unusable" }> {
  return unusable(
    where,
    `The ${privateFolderSetting} Setting in ${where} may be inside a copy of this tool's repository: ${file} cannot be read, so there is no way to tell`,
    `Check ${file}: it must be one regular file of at most 1 MiB, not a link, that your user can read, in a folder your user can list. Mend it or move it away, or choose another folder: ${repairWithExample(where)}`,
  );
}
