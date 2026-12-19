import { randomBytes } from "node:crypto";
import { mkdir, open, rename, rm } from "node:fs/promises";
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

const recordLimitBytes = 64 * 1024 * 1024;

export function readCatalogueBytes(root: string, path: string): BytesRead {
  const read = readRootedFile(root, relative(root, path), recordLimitBytes);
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

export async function writeCatalogueBytes(
  path: string,
  bytes: Uint8Array,
): Promise<void> {
  const folder = dirname(path);
  await mkdir(folder, { recursive: true });
  const temporary = join(folder, `.${randomBytes(6).toString("hex")}.writing`);
  const handle = await open(temporary, "wx", 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
  const folderHandle = await open(folder, "r");
  try {
    await folderHandle.sync();
  } finally {
    await folderHandle.close();
  }
}

export function writeCatalogueJson(
  path: string,
  value: unknown,
): Promise<void> {
  return writeCatalogueBytes(
    path,
    new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`),
  );
}

export function fieldOf(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return undefined;
  return Object.hasOwn(value, key) ? Reflect.get(value, key) : undefined;
}

export function textOf(value: unknown, key: string): string | undefined {
  const field = fieldOf(value, key);
  return typeof field === "string" ? field : undefined;
}
