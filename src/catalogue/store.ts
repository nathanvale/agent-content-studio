import { fieldOf } from "../settings/rules.ts";
import { mkdir } from "node:fs/promises";
import { dirname, relative } from "node:path";
import {
  readRootedFile,
  type RootedWriteResult,
  writeRootedFile,
} from "agent-cli-kernel/rooted-file";
import { parseStrictJson } from "./strict-text.ts";

export type BytesRead =
  | { readonly kind: "read"; readonly bytes: Uint8Array }
  | { readonly kind: "missing" }
  | { readonly kind: "unreadable"; readonly reason: string };

type JsonRead =
  | { readonly kind: "read"; readonly value: unknown }
  | { readonly kind: "missing" }
  | { readonly kind: "unreadable"; readonly reason: string };

const bytesLimit = 64 * 1024 * 1024;

export function readCatalogueBytes(root: string, path: string): BytesRead {
  const read = readRootedFile(root, relative(root, path), bytesLimit);
  switch (read.kind) {
    case "read":
      return { kind: "read", bytes: read.bytes };
    case "missing":
      return { kind: "missing" };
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
        reason: `${relative(root, path)} is not UTF-8 JSON: ${parsed.cause.message}`,
      };
}

type WriteOutcome = "written" | "exists";

function refusal(path: string, detail: string, repair: string): Error {
  return new Error(`${path} was not written: ${detail}. ${repair}`);
}

function outcomeOf(result: RootedWriteResult, path: string): WriteOutcome {
  switch (result.kind) {
    case "written":
      return "written";
    case "missing":
      return failure(
        refusal(
          path,
          "the catalogue folder is missing",
          "Run the command again so it recreates the catalogue folder.",
        ),
      );
    case "refused":
      return failure(
        refusal(
          path,
          result.message,
          "Replace the linked or special entry with a plain catalogue folder, then run the command again.",
        ),
      );
    case "failed":
      return failedOutcome(result, path);
    case "unconfirmed":
      return failure(
        refusal(
          path,
          `the new record may be in place, but its ${result.step} step was not confirmed (${result.message})`,
          "Run the command again; it reads the record back before it writes.",
        ),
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
    case "open":
    case "chmod":
    case "write":
    case "file-sync":
    case "rename":
    case "link":
      return failure(
        refusal(
          path,
          `the ${result.step} step failed with ${result.code}, and the record is unchanged`,
          "Free disk space or fix the catalogue folder permissions, then run the command again.",
        ),
      );
    default: {
      const unhandled: never = result;
      return unhandled;
    }
  }
}

function failure(error: Error): never {
  throw error;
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
  await mkdir(dirname(path), { recursive: true });
  const result = writeRootedFile(root, relative(root, path), bytes, {
    mode: 0o600,
    createOnly,
  });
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
