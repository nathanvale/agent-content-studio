import { removeAccounts } from "../shared/account-text.ts";
import { fieldOf } from "../settings/rules.ts";
import { unknownReport, setupCommand } from "./rules.ts";
import type { Check, CheckReport, FixProgram } from "./rules.ts";

export type ToolList =
  | { readonly kind: "missing" }
  | { readonly kind: "unfinished" }
  | { readonly kind: "not-started"; readonly reason: string }
  | {
      readonly kind: "listed";
      readonly exitCode: number;
      readonly stdout: string;
      readonly stderr: string;
    };

export interface Checkout {
  listTools(): Promise<ToolList>;
  readLockfile(): Promise<string | undefined>;
  installedFolder(name: string): Promise<string | undefined>;
}

function fieldsOf(value: unknown): [string, unknown][] | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return undefined;
  return Object.keys(value).map((key) => [key, fieldOf(value, key)]);
}

function parsedJson(text: string): unknown {
  try {
    return Bun.JSONC.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

function setupFix(cause: string, action: string): CheckReport {
  return {
    status: "fail",
    cause,
    repair: {
      applicability: "setup",
      action: `${action}: run ${setupCommand}`,
    },
  };
}

type PinnedTool = {
  readonly name: string;
  readonly version: string;
  readonly ready: boolean;
};

function pinnedToolsOf(listing: unknown): PinnedTool[] | undefined {
  const pinned = fieldsOf(listing);
  if (pinned === undefined) return undefined;
  const tools: PinnedTool[] = [];
  for (const [name, entries] of pinned) {
    if (!Array.isArray(entries)) return undefined;
    const listed: readonly unknown[] = entries;
    for (const entry of listed) {
      const version = fieldOf(entry, "version");
      if (typeof version !== "string") return undefined;
      tools.push({
        name,
        version,
        ready:
          fieldOf(entry, "installed") === true &&
          fieldOf(entry, "active") === true,
      });
    }
  }
  return tools;
}

async function toolsPinned(checkout: Checkout): Promise<CheckReport> {
  const listing = await checkout.listTools();
  if (listing.kind === "missing")
    return {
      status: "fail",
      cause: "mise is not on PATH, so the pinned tools cannot be installed.",
      repair: {
        applicability: "person",
        action: `Install mise with its one-line installer from mise.jdx.dev, then run ${setupCommand}`,
      },
    };
  if (listing.kind === "unfinished")
    return unknownReport(
      "mise ls did not finish within its time limit or wrote more output than this tool reads.",
    );
  if (listing.kind === "not-started")
    return unknownReport(`mise did not start: ${listing.reason}`);
  const tools =
    listing.exitCode === 0 ? pinnedToolsOf(parsedJson(listing.stdout)) : null;
  if (tools === null)
    return unknownReport(
      `mise ls exited ${String(listing.exitCode)}: ${removeAccounts(listing.stderr.trim().split("\n")[0] ?? "")}`,
    );
  if (tools === undefined)
    return unknownReport("mise ls printed a tool list this tool cannot read.");
  const unready = tools.filter((tool) => !tool.ready);
  if (unready.length > 0)
    return setupFix(
      `${unready.map((tool) => `${tool.name} ${tool.version}`).join(", ")} pinned in mise.toml, not installed or not active.`,
      "Install the pinned tools",
    );
  return {
    status: "pass",
    cause:
      tools.length === 0
        ? "No tools are pinned."
        : `${tools.map((tool) => `${tool.name} ${tool.version}`).join(", ")} ${tools.length === 1 ? "matches its pin" : "match their pins"}.`,
    repair: null,
  };
}

const packageName = /^(?:@[a-zA-Z0-9._~-]+\/)?[a-zA-Z0-9._~-]+$/;

const outsideStore = ["workspace:", "link:", "file:"];

type LockedPackage = { readonly resolved: string; readonly declared: string };

function lockedGroup(
  declared: unknown,
  packages: unknown,
  locked: Map<string, LockedPackage>,
): boolean {
  const names = declared === undefined ? [] : fieldsOf(declared);
  if (names === undefined) return false;
  for (const [name, spec] of names) {
    const entry = fieldOf(packages, name);
    const resolved: unknown = Array.isArray(entry) ? entry[0] : undefined;
    if (
      typeof resolved !== "string" ||
      typeof spec !== "string" ||
      !packageName.test(name)
    )
      return false;
    locked.set(name, { resolved, declared: spec });
  }
  return true;
}

function lockedPackagesOf(
  lock: unknown,
): Map<string, LockedPackage> | undefined {
  const root = fieldOf(fieldOf(lock, "workspaces"), "");
  const packages = fieldOf(lock, "packages");
  if (fieldsOf(root) === undefined || fieldsOf(packages) === undefined)
    return undefined;
  const locked = new Map<string, LockedPackage>();
  const read = ["dependencies", "devDependencies"].every((group) =>
    lockedGroup(fieldOf(root, group), packages, locked),
  );
  return read ? locked : undefined;
}

function storeKeyOf(folder: string, name: string): string | undefined {
  const parts = folder.split(/[\\/]/);
  const store = parts.lastIndexOf(".bun");
  if (store === -1) return undefined;
  const below = parts.slice(store + 2).join("/");
  return below === `node_modules/${name}` ? parts[store + 1] : undefined;
}

function matchesLock(resolved: string, folder: string | undefined): boolean {
  const name = resolved.slice(0, resolved.indexOf("@", 1));
  const key = folder === undefined ? undefined : storeKeyOf(folder, name);
  const expected = resolved.replaceAll(/[/:#]/g, "+");
  return key === expected || key?.startsWith(`${expected}+`) === true;
}

async function packagesLocked(checkout: Checkout): Promise<CheckReport> {
  const text = await checkout.readLockfile();
  if (text === undefined) return unknownReport("bun.lock cannot be read.");
  const locked = lockedPackagesOf(parsedJson(text));
  if (locked === undefined)
    return unknownReport(
      "bun.lock holds a package list this tool cannot read.",
    );
  const local = [...locked].find(([, { declared }]) =>
    outsideStore.some((prefix) => declared.startsWith(prefix)),
  );
  if (local !== undefined)
    return unknownReport(
      `${local[0]} is declared as ${local[1].declared}, and packages.locked compares only packages installed from bun's store.`,
    );
  const differing: string[] = [];
  for (const [name, { resolved }] of locked)
    if (!matchesLock(resolved, await checkout.installedFolder(name)))
      differing.push(name);
  if (differing.length > 0)
    return setupFix(
      `${String(differing.length)} of ${String(locked.size)} direct packages differ from bun.lock: ${differing.join(", ")}.`,
      "Install the locked packages",
    );
  return {
    status: "pass",
    cause: `${String(locked.size)} direct packages match bun.lock.`,
    repair: null,
  };
}

function fixWith(
  program: FixProgram | undefined,
  tool: string,
  args: readonly string[],
): Pick<Check, "fix"> {
  return program === undefined
    ? {}
    : {
        fix: {
          program: [tool, ...args].join(" "),
          person: false,
          run: (change) => program(change, tool, args),
        },
      };
}

export function localChecks(
  checkout: Checkout,
  program?: FixProgram,
): readonly Check[] {
  return [
    {
      id: "tools.pinned",
      requires: [],
      look: () => toolsPinned(checkout),
      ...fixWith(program, "mise", ["install"]),
    },
    {
      id: "packages.locked",
      requires: ["tools.pinned"],
      look: () => packagesLocked(checkout),
      ...fixWith(program, "bun", ["install", "--frozen-lockfile"]),
    },
  ];
}
