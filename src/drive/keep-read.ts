import type { Parsed } from "../pack/rules.ts";
import { removeKeepAccount } from "../shared/account-text.ts";
import { decodeDrive, parseDrive, parseDriveList } from "./rules.ts";
import { signInFlags, signInText } from "./sign-ins.ts";

type GogExit = Parameters<typeof decodeDrive>[0];
type DriveItem = Extract<
  ReturnType<typeof parseDrive>,
  { readonly ok: true }
>["value"][number];

export type DriveRead = {
  readonly account: Parsed<string>;
  gog(args: readonly string[]): Promise<GogExit>;
};

type NotCheckedScope = "keep" | "copy";

type ReadOutcome =
  | { readonly ok: true; readonly json: unknown }
  | { readonly ok: false; readonly missing: true; readonly cause: string }
  | {
      readonly ok: false;
      readonly missing: false;
      readonly scope: NotCheckedScope;
      readonly cause: string;
      readonly repair: string;
    };

type ListOutcome =
  | { readonly ok: true; readonly items: readonly DriveItem[] }
  | {
      readonly ok: false;
      readonly scope: NotCheckedScope;
      readonly cause: string;
      readonly repair: string;
    };

export type DriveFolderEntries = {
  readonly live: readonly DriveItem[];
  readonly binned: readonly DriveItem[];
};

type FolderLookup =
  | { readonly kind: "found"; readonly bag: DriveItem }
  | { readonly kind: "missing"; readonly place: string | null }
  | { readonly kind: "in-bin"; readonly places: readonly string[] }
  | { readonly kind: "changed"; readonly place: string }
  | {
      readonly kind: "not-checked";
      readonly scope: NotCheckedScope;
      readonly place: string | null;
      readonly cause: string;
      readonly repair: string;
    };

const searchLimit = 100;
export const notStartedRepair =
  "Check that gog is installed and runs from a terminal, then run this command again";
export const notInstalled = {
  cause: "The Keep Port runs gog, and gog is not on PATH",
  repair: `Install gog. If gog auth list does not name your Google account, sign it in with gog auth add <your Google account> ${signInFlags.join(" ")}. Then run this command again.`,
};
const incompleteRepair =
  "Look at the copy's folder in Drive by hand, then run keep check again.";

export function withAccountRepair(repair: string): string {
  return `${repair} gog auth list names the accounts gog has signed in; sign in one that is not there yet with gog auth add <account> ${signInFlags.join(" ")}.`;
}

export function signInRepair(
  reason: "no-account" | "no-credentials" | "no-token",
): string {
  switch (reason) {
    case "no-account":
      return "Set the keep-account Setting in the user Layer to the gog account that owns the keep-folder (gog auth list names them), then run this command again.";
    case "no-credentials":
      return `Give gog its OAuth client with gog auth credentials <the OAuth client ID JSON file>, then sign in. ${signInText} Then run this command again.`;
    case "no-token":
      return `Sign gog in again. ${signInText} Check it with gog auth list --check, then run this command again.`;
    default: {
      const unhandled: never = reason;
      return unhandled;
    }
  }
}

export function parentOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash);
}

export function baseOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

export async function driveCommandItems(
  account: Parsed<string>,
  run: (args: readonly string[]) => Promise<GogExit>,
  args: readonly string[],
  context: { readonly rerun: string; readonly folderSetting: string },
): Promise<readonly DriveItem[]> {
  if (!account.ok)
    throw new Error(`${account.cause}. ${withAccountRepair(account.repair)}`);
  const full = ["--account", account.value, ...args, "--json", "--no-input"];
  const answer = decodeDrive(await run(full), (text) =>
    removeKeepAccount(text, account.value),
  );
  switch (answer.kind) {
    case "answered": {
      const parsed = parseDrive(answer.json);
      if (!parsed.ok) throw new Error(`${parsed.cause}. ${parsed.repair}`);
      return parsed.value;
    }
    case "signed-out":
      throw new Error(
        `gog is not signed in to Drive (${answer.cause}). ${signInRepair(answer.reason)}`,
      );
    case "rate-limited":
      throw new Error(
        `Drive rate limited the Keep Port (${answer.cause}). Wait a minute, then run ${context.rerun} again; it finishes the copy and uploads no file that Drive already holds`,
      );
    case "missing":
      throw new Error(
        `Drive has no item that the Keep Port asked for (${answer.cause}). Run ${context.rerun} again; if it repeats, check the ${context.folderSetting} Setting`,
      );
    case "not-installed":
      throw new Error(`${notInstalled.cause}. ${notInstalled.repair}`);
    case "not-started":
      throw new Error(
        `gog did not start (${answer.cause}). ${notStartedRepair}`,
      );
    case "refused":
      throw new Error(
        `${answer.cause}. Run ${context.rerun} again once gog works from a terminal`,
      );
    default: {
      const unhandled: never = answer;
      return unhandled;
    }
  }
}

async function driveRead(
  reader: DriveRead,
  args: readonly string[],
): Promise<ReadOutcome> {
  if (!reader.account.ok)
    return {
      ok: false,
      missing: false,
      scope: "keep",
      cause: reader.account.cause,
      repair: withAccountRepair(reader.account.repair),
    };
  const account = reader.account.value;
  const full = ["--account", account, ...args, "--json", "--no-input"];
  const answer = decodeDrive(await reader.gog(full), (text) =>
    removeKeepAccount(text, account),
  );
  switch (answer.kind) {
    case "answered":
      return { ok: true, json: answer.json };
    case "missing":
      return { ok: false, missing: true, cause: answer.cause };
    case "signed-out":
      return {
        ok: false,
        missing: false,
        scope: "keep",
        cause: `gog is not signed in to Drive (${answer.cause})`,
        repair: signInRepair(answer.reason),
      };
    case "rate-limited":
      return {
        ok: false,
        missing: false,
        scope: "keep",
        cause: `Drive rate limited the Keep Port (${answer.cause})`,
        repair: "Wait a minute, then run this command again.",
      };
    case "not-installed":
      return { ok: false, missing: false, scope: "keep", ...notInstalled };
    case "not-started":
      return {
        ok: false,
        missing: false,
        scope: "keep",
        cause: `gog did not start (${answer.cause})`,
        repair: `${notStartedRepair}.`,
      };
    case "refused":
      return {
        ok: false,
        missing: false,
        scope: "keep",
        cause: `The Keep Port cannot reach Drive (${answer.cause})`,
        repair:
          "Check your network connection and that gog works from a terminal, then run this command again.",
      };
    default: {
      const unhandled: never = answer;
      return unhandled;
    }
  }
}

export async function findDriveItems(
  reader: DriveRead,
  query: string,
): Promise<ListOutcome> {
  const read = await driveRead(reader, [
    "drive",
    "search",
    query,
    "--raw-query",
    "--max",
    String(searchLimit),
  ]);
  if (!read.ok) {
    return read.missing
      ? {
          ok: false,
          scope: "copy",
          cause: `Drive has no item that the Keep Port asked for (${read.cause})`,
          repair: "Run this command again once Drive is available.",
        }
      : {
          ok: false,
          scope: read.scope,
          cause: read.cause,
          repair: read.repair,
        };
  }
  const parsed = parseDriveList(read.json, searchLimit);
  if (!parsed.ok)
    return {
      ok: false,
      scope: "copy",
      cause: parsed.cause,
      repair: parsed.repair,
    };
  if (parsed.value.incomplete)
    return {
      ok: false,
      scope: "copy",
      cause:
        "Drive did not return the whole list for a search, so an item may be missing from it",
      repair: incompleteRepair,
    };
  return { ok: true, items: parsed.value.items };
}

export async function readDriveItem(
  reader: DriveRead,
  place: string,
  fields: string,
): Promise<
  | { readonly kind: "found"; readonly item: DriveItem }
  | { readonly kind: "missing" }
  | {
      readonly kind: "error";
      readonly scope: NotCheckedScope;
      readonly cause: string;
      readonly repair: string;
    }
> {
  const read = await driveRead(reader, [
    "drive",
    "get",
    place,
    "--fields",
    fields,
  ]);
  if (!read.ok)
    return read.missing
      ? { kind: "missing" }
      : {
          kind: "error",
          scope: read.scope,
          cause: read.cause,
          repair: read.repair,
        };
  const parsed = parseDrive(read.json);
  if (!parsed.ok)
    return {
      kind: "error",
      scope: "copy",
      cause: parsed.cause,
      repair: parsed.repair,
    };
  const [item] = parsed.value;
  return item === undefined ? { kind: "missing" } : { kind: "found", item };
}

export async function listFolderEntries(
  reader: DriveRead,
  parent: string,
): Promise<
  | { readonly ok: true; readonly children: DriveFolderEntries }
  | {
      readonly ok: false;
      readonly scope: NotCheckedScope;
      readonly cause: string;
      readonly repair: string;
    }
> {
  const live = await findDriveItems(
    reader,
    `'${parent}' in parents and trashed = false`,
  );
  if (!live.ok) return live;
  const binned = await findDriveItems(
    reader,
    `'${parent}' in parents and trashed = true`,
  );
  if (!binned.ok) return binned;
  return { ok: true, children: { live: live.items, binned: binned.items } };
}

async function findBySavedPlace(
  reader: DriveRead,
  savedPlace: string,
): Promise<FolderLookup> {
  const got = await readDriveItem(
    reader,
    savedPlace,
    "id,name,mimeType,trashed",
  );
  if (got.kind === "missing") return { kind: "missing", place: savedPlace };
  if (got.kind === "error")
    return {
      kind: "not-checked",
      scope: got.scope,
      place: savedPlace,
      cause: got.cause,
      repair: got.repair,
    };
  if (got.item.mimeType === undefined)
    return {
      kind: "not-checked",
      scope: "copy",
      place: savedPlace,
      cause: `Drive gave no mimeType for saved folder ${savedPlace}`,
      repair: "Inspect the Drive item by hand, then run keep check again.",
    };
  if (!got.item.folder) return { kind: "changed", place: savedPlace };
  if (got.item.trashed === true)
    return { kind: "in-bin", places: [got.item.id] };
  return { kind: "found", bag: got.item };
}

export async function findCopyFolder(
  reader: DriveRead,
  contentHash: string,
  savedPlace?: string,
): Promise<FolderLookup> {
  if (savedPlace !== undefined) return findBySavedPlace(reader, savedPlace);
  const live = await findDriveItems(
    reader,
    `name = '${contentHash}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
  );
  if (!live.ok)
    return {
      kind: "not-checked",
      scope: live.scope,
      place: null,
      cause: live.cause,
      repair: live.repair,
    };
  const liveBags = live.items.filter(
    (item) => item.folder && item.name === contentHash,
  );
  if (liveBags.length > 1)
    return {
      kind: "not-checked",
      scope: "copy",
      place: null,
      cause: `Found ${String(liveBags.length)} live Keep copies named ${contentHash} in Drive`,
      repair:
        "Keep one valid copy in Drive, rename or remove the extra copies by hand, then run keep check again.",
    };
  if (liveBags[0] !== undefined) return { kind: "found", bag: liveBags[0] };
  const binned = await findDriveItems(
    reader,
    `name = '${contentHash}' and mimeType = 'application/vnd.google-apps.folder' and trashed = true`,
  );
  if (!binned.ok)
    return {
      kind: "not-checked",
      scope: binned.scope,
      place: null,
      cause: binned.cause,
      repair: binned.repair,
    };
  const binnedBags = binned.items.filter(
    (item) => item.folder && item.name === contentHash,
  );
  return binnedBags.length > 0
    ? { kind: "in-bin", places: binnedBags.map((item) => item.id) }
    : { kind: "missing", place: null };
}
