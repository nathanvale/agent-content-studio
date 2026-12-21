import { stripVTControlCharacters } from "node:util";
import { setupCommand } from "../doctor/rules.ts";
import { accountOf } from "../settings/rules.ts";

export const otherAccountRepair = `Sign nlm in as the studio-account Setting's account under a profile of its own, which leaves the saved sign-in alone: run nlm login --profile <a new profile name>, then nlm login switch <that name>. If a profile already holds that account, run nlm login switch <its name>. Or change the studio-account Setting. Then run setup again: ${setupCommand}`;

export const signInReplaceText =
  "On a wrong account nlm opens a second browser and saves whichever account signs in there over that profile's saved sign-in";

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

const noProfiles = "No profiles found.\nRun 'nlm login' to create a profile.";
const listHeader = "Available profiles:";

type ProfileAccount =
  | { readonly kind: "none" }
  | { readonly kind: "unreadable" }
  | { readonly kind: "unknown-account" }
  | { readonly kind: "account"; readonly account: string };

export function profileAccountIn(
  stdout: string,
  profile: string,
): ProfileAccount {
  if (!/^\S+$/.test(profile)) return { kind: "unreadable" };
  const lines = linesOf(stdout);
  const said = lines.filter((line) => line !== "");
  if (said.join("\n") === noProfiles) return { kind: "none" };
  if (said[0] !== listHeader) return { kind: "unreadable" };
  const value = valueAfter(
    lines.slice(lines.indexOf(listHeader) + 1),
    `${profile}:`,
    (line) => line.includes(":"),
  );
  if (value === undefined) return { kind: "none" };
  if (value === "Unknown" || value === "(invalid)")
    return { kind: "unknown-account" };
  const account = accountOf(value);
  return account === undefined
    ? { kind: "unreadable" }
    : { kind: "account", account };
}
