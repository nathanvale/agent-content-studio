import { stripVTControlCharacters } from "node:util";
import { setupCommand } from "../doctor/rules.ts";
import { accountOf } from "../settings/rules.ts";

export const otherAccountRepair = `Sign nlm in as the studio-account Setting's account with nlm login --clear --force, or choose the NotebookLM profile that holds it with nlm login switch <profile>, or change the studio-account Setting, then run setup again: ${setupCommand}`;

function linesOf(stdout: string): readonly string[] {
  return stripVTControlCharacters(stdout)
    .split("\n")
    .map((line) => line.trim());
}

function valueAfter(
  lines: readonly string[],
  label: string,
  ends: (line: string) => boolean,
): string | undefined {
  const at = lines.findIndex((line) => line.startsWith(label));
  if (at === -1) return undefined;
  const beside = lines[at]?.slice(label.length).trim() ?? "";
  if (beside !== "") return beside;
  const below = lines.slice(at + 1);
  const end = below.findIndex(ends);
  return below.slice(0, end === -1 ? undefined : end).join("");
}

export function accountIn(stdout: string): string | undefined {
  return accountOf(
    valueAfter(linesOf(stdout), "Account:", (line) => line === ""),
  );
}

type ProfileAccount =
  | { readonly kind: "none" }
  | { readonly kind: "unreadable" }
  | { readonly kind: "account"; readonly account: string };

export function profileAccountIn(
  stdout: string,
  profile: string,
): ProfileAccount {
  if (!/^\S+$/.test(profile)) return { kind: "unreadable" };
  const value = valueAfter(linesOf(stdout), `${profile}:`, (line) =>
    line.includes(":"),
  );
  if (value === undefined || value === "Unknown") return { kind: "none" };
  const account = accountOf(value);
  return account === undefined
    ? { kind: "unreadable" }
    : { kind: "account", account };
}
