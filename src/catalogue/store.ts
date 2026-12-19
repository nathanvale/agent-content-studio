import { fieldOf } from "../settings/rules.ts";
import { randomBytes } from "node:crypto";
import { link, mkdir, open, rename, rm } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { readRootedFile } from "agent-cli-kernel/rooted-file";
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

async function syncFolder(folder: string): Promise<void> {
  const handle = await open(folder, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function writeTemporary(
  path: string,
  bytes: Uint8Array,
): Promise<string> {
  if (bytes.length > bytesLimit)
    throw new Error(
      `${path} would hold ${String(bytes.length)} bytes, over the catalogue limit of ${String(bytesLimit)}.`,
    );
  const folder = dirname(path);
  await mkdir(folder, { recursive: true });
  const temporary = join(folder, `.${randomBytes(6).toString("hex")}.writing`);
  try {
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
  return temporary;
}

export async function writeCatalogueBytes(
  path: string,
  bytes: Uint8Array,
): Promise<void> {
  const temporary = await writeTemporary(path, bytes);
  try {
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
  await syncFolder(dirname(path));
}

export async function createCatalogueBytes(
  path: string,
  bytes: Uint8Array,
): Promise<"created" | "exists"> {
  const temporary = await writeTemporary(path, bytes);
  try {
    await link(temporary, path);
  } catch (error) {
    if (Reflect.get(Object(error), "code") === "EEXIST") return "exists";
    throw error;
  } finally {
    await rm(temporary, { force: true });
  }
  await syncFolder(dirname(path));
  return "created";
}

export function jsonBytes(value: unknown): Uint8Array {
  return new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`);
}

export function textOf(value: unknown, key: string): string | undefined {
  const field = fieldOf(value, key);
  return typeof field === "string" ? field : undefined;
}
