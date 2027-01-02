import { fieldOf } from "../pack/rules.ts";
import type { Parsed, Refused } from "../pack/rules.ts";
import { unknownCause } from "../doctor/rules.ts";
import type { FoundProgramExit } from "../doctor/rules.ts";
import type { ReadableFolderSetting } from "../keep/rules.ts";

type GogRan = Extract<FoundProgramExit, { readonly kind: "exited" }>;

type GogAnswer =
  | { readonly kind: "answered"; readonly json: unknown }
  | {
      readonly kind: "signed-out";
      readonly reason: "no-account" | "no-credentials" | "no-token";
      readonly cause: string;
    }
  | { readonly kind: "rate-limited"; readonly cause: string }
  | { readonly kind: "missing"; readonly cause: string }
  | { readonly kind: "not-started"; readonly cause: string }
  | { readonly kind: "not-installed" }
  | { readonly kind: "refused"; readonly cause: string };

type DriveItem = {
  readonly id: string;
  readonly name: string;
  readonly mimeType: string | undefined;
  readonly folder: boolean;
  readonly md5: string | undefined;
  readonly sha256: string | undefined;
  readonly trashed: boolean | undefined;
  readonly shared: boolean | undefined;
  readonly driveId: string | undefined;
  readonly writeAccess: WriteAccess;
};

type WriteAccess = "writable" | "read-only" | "not-asked" | "unreadable";

function writeAccessOf(capabilities: unknown): WriteAccess {
  if (capabilities === undefined) return "not-asked";
  if (
    typeof capabilities !== "object" ||
    capabilities === null ||
    Array.isArray(capabilities)
  )
    return "unreadable";
  const add = fieldOf(capabilities, "canAddChildren");
  if (add === true) return "writable";
  if (add === undefined || add === false) return "read-only";
  return "unreadable";
}

const folderType = "application/vnd.google-apps.folder";
const usageExit = 2;
const emptyExit = 3;
const noCredentialsExit = 10;
const missingAccount = /missing --account/;
const signedOutExit = 4;
const notFoundExit = 5;
const deniedExit = 6;
const rateLimitedExit = 7;
const retryableExit = 8;

function refuse(cause: string, repair: string): Refused {
  return { ok: false, cause, repair };
}

function firstLine(text: string): string {
  const line = (text.trim().split("\n")[0] ?? "").trim().replace(/\.$/, "");
  return line.length > 200 ? `${line.slice(0, 200)}...` : line;
}

export function refusalField(
  stdout: string,
  field: "code" | "message",
): unknown {
  const read = readJson(stdout);
  return read.ok ? fieldOf(fieldOf(read.value, "error"), field) : undefined;
}

function errorMessage(exit: GogRan): string {
  if (exit.exitCode === 0) return exit.stderr;
  const message = refusalField(exit.stdout, "message");
  return typeof message === "string" && message.trim() !== ""
    ? message
    : exit.stderr;
}

function readJson(stdout: string): Parsed<unknown> {
  try {
    const value: unknown = JSON.parse(stdout);
    return { ok: true, value };
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return refuse(
      "gog answered with output that is not JSON",
      "Check that gog is the version the recorded fixtures name, then run this command again.",
    );
  }
}

export function decodeDrive(
  exit: FoundProgramExit,
  hide: (text: string) => string,
): GogAnswer {
  switch (exit.kind) {
    case "exited":
      return decodeRan(exit, hide);
    case "not-found":
      return { kind: "not-installed" };
    case "not-started":
      return { kind: "not-started", cause: hide(exit.reason) };
    case "could-not-tell":
      return { kind: "not-started", cause: hide(exit.cause) };
    case "cut-short":
    case "timed-out":
    case "signalled":
    case "left-running":
    case "unstopped":
      return {
        kind: "refused",
        cause: unknownCause(exit, {
          program: "gog",
          command: "gog",
          reader: "the Keep Port",
          timeLimit: "time limit",
        }),
      };
    default: {
      const unhandled: never = exit;
      return unhandled;
    }
  }
}

function decodeRan(exit: GogRan, hide: (text: string) => string): GogAnswer {
  const message = errorMessage(exit);
  const detail = firstLine(hide(message));
  switch (exit.exitCode) {
    case 0: {
      const json = readJson(exit.stdout);
      return json.ok
        ? { kind: "answered", json: json.value }
        : { kind: "refused", cause: json.cause };
    }
    case emptyExit:
      return { kind: "answered", json: { files: [] } };
    case usageExit:
      return missingAccount.test(message)
        ? { kind: "signed-out", reason: "no-account", cause: detail }
        : { kind: "refused", cause: `gog exited 2: ${detail}` };
    case signedOutExit:
      return { kind: "signed-out", reason: "no-token", cause: detail };
    case noCredentialsExit:
      return { kind: "signed-out", reason: "no-credentials", cause: detail };
    case rateLimitedExit:
    case retryableExit:
      return { kind: "rate-limited", cause: detail };
    case notFoundExit:
      return { kind: "missing", cause: detail };
    case deniedExit:
      return { kind: "refused", cause: `Drive denied the request: ${detail}` };
    default:
      return {
        kind: "refused",
        cause: `gog exited ${String(exit.exitCode)}: ${detail}`,
      };
  }
}

function sharingOf(
  raw: unknown,
): Pick<DriveItem, "shared" | "driveId"> | undefined {
  const shared = fieldOf(raw, "shared");
  const driveId = fieldOf(raw, "driveId");
  if (shared !== undefined && typeof shared !== "boolean") return undefined;
  if (driveId !== undefined && typeof driveId !== "string") return undefined;
  return { shared, driveId };
}

function itemOf(raw: unknown): DriveItem | undefined {
  const id = fieldOf(raw, "id");
  const name = fieldOf(raw, "name");
  const mimeType = fieldOf(raw, "mimeType");
  const md5 = fieldOf(raw, "md5Checksum");
  const sha256 = fieldOf(raw, "sha256Checksum");
  const trashed = fieldOf(raw, "trashed");
  const capabilities = fieldOf(raw, "capabilities");
  if (typeof id !== "string" || id === "" || typeof name !== "string")
    return undefined;
  if (
    md5 !== undefined &&
    (typeof md5 !== "string" || !/^[0-9a-f]{32}$/.test(md5))
  )
    return undefined;
  if (
    sha256 !== undefined &&
    (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256))
  )
    return undefined;
  if (mimeType !== undefined && typeof mimeType !== "string") return undefined;
  if (trashed !== undefined && typeof trashed !== "boolean") return undefined;
  const sharing = sharingOf(raw);
  if (sharing === undefined) return undefined;
  return {
    id,
    name,
    mimeType,
    folder: mimeType === folderType,
    md5,
    sha256,
    trashed,
    ...sharing,
    writeAccess: writeAccessOf(capabilities),
  };
}

const shapeRepair =
  "Record the gog fixtures again with bun run record:drive, then update the drive gateway parser to the shape they show.";

export function parseDrive(raw: unknown): Parsed<readonly DriveItem[]> {
  const listed = Array.isArray(raw) ? raw : fieldOf(raw, "files");
  if (Array.isArray(listed)) {
    const items: DriveItem[] = [];
    for (const entry of listed) {
      const item = itemOf(entry);
      if (item === undefined)
        return refuse(
          "gog listed a Drive item without a text id and name, or with a malformed md5Checksum",
          shapeRepair,
        );
      items.push(item);
    }
    return { ok: true, value: items };
  }
  const single = itemOf(fieldOf(raw, "file") ?? fieldOf(raw, "folder") ?? raw);
  return single === undefined
    ? refuse(
        "gog answered with no Drive item: no files list, and no text id and name",
        shapeRepair,
      )
    : { ok: true, value: [single] };
}

export function parseDriveList(
  raw: unknown,
  limit = 100,
): Parsed<{
  readonly items: readonly DriveItem[];
  readonly incomplete: boolean;
}> {
  const parsed = parseDrive(raw);
  if (!parsed.ok) return parsed;
  if (parsed.value.some((item) => item.mimeType === undefined))
    return refuse("gog listed a Drive item without a mimeType", shapeRepair);
  const hasMore = fieldOf(raw, "has_more");
  const nextPage = fieldOf(raw, "nextPageToken");
  if (
    !(hasMore === undefined || typeof hasMore === "boolean") ||
    !(nextPage === undefined || typeof nextPage === "string")
  )
    return refuse(
      "gog answered a Drive search with a has_more that is not true or false, or a nextPageToken that is not text",
      shapeRepair,
    );
  const incomplete =
    parsed.value.length >= limit ||
    hasMore === true ||
    (nextPage !== undefined && nextPage !== "");
  return { ok: true, value: { items: parsed.value, incomplete } };
}

export function decideKeepFolder(
  item: DriveItem | undefined,
  notFolderRepair: string,
): Parsed<"ready"> {
  if (item?.folder !== true)
    return refuse(
      "The keep-folder Setting names a Drive item that is not a folder",
      notFolderRepair,
    );
  if (item.trashed === true)
    return refuse(
      "The keep-folder Setting names a Drive folder that is in Drive's bin",
      "Restore that folder from Drive's bin, or set the keep-folder Setting to a live Drive folder this account can write, then run this command again.",
    );
  switch (item.writeAccess) {
    case "writable":
      return { ok: true, value: "ready" };
    case "read-only":
      return refuse(
        "The keep-folder Setting names a Drive folder this account can only read",
        "Ask the folder's owner to give this account edit access, or set the keep-folder Setting to a Drive folder this account can write, then run this command again.",
      );
    case "not-asked":
      return refuse(
        "gog answered with no capabilities for the keep-folder",
        shapeRepair,
      );
    case "unreadable":
      return refuse(
        "gog answered with a keep-folder capabilities.canAddChildren that is not true or false",
        shapeRepair,
      );
    default: {
      const unhandled: never = item.writeAccess;
      return unhandled;
    }
  }
}

export function decideReadableFolder(
  item: DriveItem | undefined,
  setting: ReadableFolderSetting = "memes-folder",
): Parsed<{ readonly name: string; readonly shared: boolean }> {
  const setRepair = `Set the ${setting} Setting to the ID of a live Drive folder this account can write, then run this command again.`;
  if (item?.folder !== true)
    return refuse(
      `The ${setting} Setting names a Drive item that is not a folder`,
      setRepair,
    );
  if (item.trashed === true)
    return refuse(
      `The ${setting} Setting names a Drive folder that is in Drive's bin`,
      `Restore that folder from Drive's bin, or ${setRepair.charAt(0).toLowerCase()}${setRepair.slice(1)}`,
    );
  switch (item.writeAccess) {
    case "writable":
      return {
        ok: true,
        value: {
          name: item.name,
          shared: item.shared === true || item.driveId !== undefined,
        },
      };
    case "read-only":
      return refuse(
        `The ${setting} Setting names a Drive folder this account can only read`,
        `Ask the folder's owner to give this account edit access, or ${setRepair.charAt(0).toLowerCase()}${setRepair.slice(1)}`,
      );
    case "not-asked":
      return refuse(
        `gog answered with no capabilities for the ${setting}`,
        shapeRepair,
      );
    case "unreadable":
      return refuse(
        `gog answered with a ${setting} capabilities.canAddChildren that is not true or false`,
        shapeRepair,
      );
    default: {
      const unhandled: never = item.writeAccess;
      return unhandled;
    }
  }
}

export function decideContent(
  path: string,
  localMd5: string,
  kept: DriveItem,
): Parsed<"match"> {
  if (kept.md5 === undefined)
    return refuse(
      `Drive gave no md5Checksum for ${path}`,
      "Run the same artifact promote command again; the Keep Port checks each file before it marks the copy kept.",
    );
  return kept.md5 === localMd5
    ? { ok: true, value: "match" }
    : refuse(
        `Drive's md5Checksum for ${path} is ${kept.md5}, and the local copy's MD5 is ${localMd5}`,
        "Run the same artifact promote command again; the Keep Port uploads that file again and checks it before it marks the copy kept.",
      );
}
