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

function isControlCharacter(code: number): boolean {
  return (
    code <= 0x1f ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x2028 ||
    code === 0x2029
  );
}

function hasControlCharacter(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    if (isControlCharacter(text.charCodeAt(index))) return true;
  }
  return false;
}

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
  if (hasControlCharacter(value))
    return unusable(
      where,
      `The ${privateFolderSetting} Setting in ${where} contains a control character`,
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
