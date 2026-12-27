import { fieldOf } from "../pack/rules.ts";
import { readBytes } from "../shared/read-bytes.ts";
import { lstat, mkdir } from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import { partialWrite } from "./partial-write.ts";
import {
  type RootedWriteResult,
  writeRootedFile,
} from "agent-cli-kernel/rooted-file";
import { parseStrictJson } from "../shared/strict-text.ts";

export type BytesRead =
  | { readonly kind: "read"; readonly bytes: Uint8Array }
  | { readonly kind: "missing" }
  | { readonly kind: "unreadable"; readonly reason: string };

type JsonRead =
  | { readonly kind: "read"; readonly value: unknown }
  | { readonly kind: "missing" }
  | { readonly kind: "unreadable"; readonly reason: string };

const bytesLimit = 64 * 1024 * 1024;

const rerunCommand = "then run the command again";

export function readCatalogueBytes(root: string, path: string): BytesRead {
  const read = readBytes(root, relative(root, path), bytesLimit);
  switch (read.kind) {
    case "read":
      return { kind: "read", bytes: read.bytes };
    case "missing":
      return { kind: "missing" };
    case "unopened":
      return {
        kind: "unreadable",
        reason: `${path} cannot be read (${read.code}). Check the path and its disk, ${rerunCommand}`,
      };
    case "locked":
      return {
        kind: "unreadable",
        reason: `${path} cannot be read (${read.code}). Give your user read permission on it and its folders, ${rerunCommand}`,
      };
    case "refused":
      return { kind: "unreadable", reason: read.message };
    default: {
      const unhandled: never = read;
      return unhandled;
    }
  }
}

export function readCatalogueJson(root: string, path: string): JsonRead {
  const read = readCatalogueBytes(root, path);
  if (read.kind !== "read") return read;
  const parsed = parseStrictJson(read.bytes);
  return parsed.kind === "ok"
    ? { kind: "read", value: parsed.value }
    : {
        kind: "unreadable",
        reason: `${relative(root, path)} is not UTF-8 JSON`,
      };
}

type WriteOutcome = "written" | "exists";

const rerun = `${rerunCommand}.`;

function withRerun(kernelMessage: string): string {
  return `${kernelMessage.replace(/\.\s*$/, "")}, ${rerun}`;
}

function outcomeOf(result: RootedWriteResult, path: string): WriteOutcome {
  switch (result.kind) {
    case "written":
      return "written";
    case "missing":
      return failure(
        `${path} was not written: its catalogue folder is missing. Run the command again so it recreates the folder.`,
      );
    case "refused":
      return failure(`${path} was not written: ${withRerun(result.message)}`);
    case "failed":
      return failedOutcome(result, path);
    case "unconfirmed":
      return result.step === "unlink-temp"
        ? failure(
            `${path} holds the new record, but its temporary file was not removed: ${result.message} The record stays hard-linked to a file named .${basename(path)}.tmp-<process>-<id> beside it, so every later write refuses it; remove that file, ${rerun}`,
          )
        : failure(
            `${path} may hold the new record, but its ${result.step} step was not confirmed: ${result.message} Run the command again; it reads the record back before it writes.`,
          );
    default: {
      const unhandled: never = result;
      return unhandled;
    }
  }
}

function failedOutcome(
  result: Extract<RootedWriteResult, { readonly kind: "failed" }>,
  path: string,
): WriteOutcome {
  switch (result.step) {
    case "already-exists":
      return "exists";
    case "chmod":
      return failure(
        `${path} was not written and is unchanged: ${result.message} The folder's file system did not keep the private mode 0600; move the state folder to a local disk that keeps file modes, ${rerun}`,
      );
    case "open":
    case "write":
    case "file-sync":
    case "rename":
    case "link":
      return failure(
        `${path} was not written and is unchanged: ${result.message} Free disk space or let your user write the catalogue folder, ${rerun}`,
      );
    default: {
      const unhandled: never = result;
      return unhandled;
    }
  }
}

function failure(message: string): never {
  throw new Error(message);
}

function codeOf(error: unknown): unknown {
  return Reflect.get(Object(error), "code");
}

async function entryKind(
  path: string,
): Promise<"folder" | "link" | "other" | "missing"> {
  try {
    const entry = await lstat(path);
    if (entry.isSymbolicLink()) return "link";
    return entry.isDirectory() ? "folder" : "other";
  } catch (error) {
    if (codeOf(error) === "ENOENT") return "missing";
    throw error;
  }
}

async function madeFolder(
  path: string,
): Promise<"folder" | "link" | "other" | "missing"> {
  if ((await entryKind(path)) !== "missing") return entryKind(path);
  try {
    await mkdir(path);
  } catch (error) {
    if (codeOf(error) !== "EEXIST") throw error;
  }
  return entryKind(path);
}

async function makeFolders(root: string, path: string): Promise<void> {
  await mkdir(root, { recursive: true });
  let current = root;
  for (const segment of relative(root, dirname(path)).split(sep)) {
    if (segment === "" || segment === ".") continue;
    current = join(current, segment);
    const kind = await madeFolder(current);
    if (kind === "link")
      failure(
        `${path} was not written: ${current} is a symbolic link, and the catalogue writes only inside its own folders. Replace the link with a real folder, ${rerun}`,
      );
    if (kind !== "folder")
      failure(
        `${path} was not written: ${current} is not a folder. Move it aside so the catalogue can make the folder, ${rerun}`,
      );
  }
}

const linkSettleAttempts = 10;
const linkSettleMilliseconds = 20;

async function settledRecord(root: string, path: string): Promise<boolean> {
  for (let attempt = 0; attempt < linkSettleAttempts; attempt += 1) {
    if (readCatalogueJson(root, path).kind === "read") return true;
    await Bun.sleep(linkSettleMilliseconds);
  }
  return false;
}

async function linkedOutcome(
  root: string,
  path: string,
  result: RootedWriteResult,
  createOnly: boolean,
): Promise<WriteOutcome> {
  if (createOnly && (await settledRecord(root, path))) return "exists";
  const temporary = await partialWrite(path);
  if (temporary !== undefined)
    failure(
      `${path} was not written: it is still hard-linked to ${temporary}, the temporary name a catalogue write uses while it publishes a record. Another agent-content-studio command may still be finishing that write, so wait for it and run the command again first. If the refusal stays, that write was cut short: remove it only when no other agent-content-studio command is running, ${rerun}`,
    );
  if (createOnly && readCatalogueJson(root, path).kind === "read")
    return "exists";
  return outcomeOf(result, path);
}

async function writeRecord(
  root: string,
  path: string,
  bytes: Uint8Array,
  createOnly: boolean,
): Promise<WriteOutcome> {
  if (bytes.length > bytesLimit)
    throw new Error(
      `${path} would hold ${String(bytes.length)} bytes, over the catalogue limit of ${String(bytesLimit)}.`,
    );
  await makeFolders(root, path);
  const result = writeRootedFile(root, relative(root, path), bytes, {
    mode: 0o600,
    createOnly,
  });
  if (result.kind === "refused" && result.reason === "hard-link")
    return linkedOutcome(root, path, result, createOnly);
  return outcomeOf(result, path);
}

export async function writeCatalogueBytes(
  root: string,
  path: string,
  bytes: Uint8Array,
): Promise<void> {
  await writeRecord(root, path, bytes, false);
}

export async function createCatalogueBytes(
  root: string,
  path: string,
  bytes: Uint8Array,
): Promise<"created" | "exists"> {
  const outcome = await writeRecord(root, path, bytes, true);
  return outcome === "exists" ? "exists" : "created";
}

export function jsonBytes(value: unknown): Uint8Array {
  return new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`);
}

export function textOf(value: unknown, key: string): string | undefined {
  const field = fieldOf(value, key);
  return typeof field === "string" ? field : undefined;
}
