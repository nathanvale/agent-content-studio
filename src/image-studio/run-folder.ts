import { chmodSync, lstatSync, mkdirSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { writeRootedFile } from "agent-cli-kernel/rooted-file";
import { readBytes } from "../shared/read-bytes.ts";
import { parseStrictJson } from "../shared/strict-text.ts";

const privateFolderMode = 0o700;
const privateFileMode = 0o600;

type FolderState = "ok" | "missing" | "refused";

function errorCodeOf(error: unknown): unknown {
  return Reflect.get(Object(error), "code");
}

export function checkRunFolder(folder: string): FolderState {
  try {
    const stats = lstatSync(folder);
    if (stats.isSymbolicLink() || !stats.isDirectory()) return "refused";
    if ((stats.mode & 0o077) !== 0) return "refused";
    return "ok";
  } catch (error) {
    if (errorCodeOf(error) === "ENOENT") return "missing";
    return "refused";
  }
}

export function makeRunFolder(folder: string): boolean {
  const before = checkRunFolder(folder);
  if (before === "ok") return true;
  if (before === "refused") return false;
  try {
    mkdirSync(folder, { mode: privateFolderMode });
    chmodSync(folder, privateFolderMode);
  } catch (error) {
    if (errorCodeOf(error) !== "EEXIST") return false;
  }
  return checkRunFolder(folder) === "ok";
}

export function writeRunBytes(
  folder: string,
  name: string,
  bytes: Uint8Array,
): void {
  const result = writeRootedFile(folder, name, bytes, {
    mode: privateFileMode,
    createOnly: false,
  });
  if (result.kind !== "written")
    throw new Error(`Could not write ${join(folder, name)} (${result.kind}).`);
}

export function tryWriteRunBytes(
  folder: string,
  name: string,
  bytes: Uint8Array,
): boolean {
  try {
    const result = writeRootedFile(folder, name, bytes, {
      mode: privateFileMode,
      createOnly: false,
    });
    return result.kind === "written";
  } catch (error) {
    if (typeof errorCodeOf(error) === "string") return false;
    throw error;
  }
}

export function createSentBytes(
  runFolder: string,
): "created" | "exists" | "failed" {
  const result = writeRootedFile(runFolder, "sent", new Uint8Array(0), {
    mode: privateFileMode,
    createOnly: true,
  });
  if (result.kind === "written") return "created";
  if (result.kind === "failed" && result.step === "already-exists")
    return "exists";
  return "failed";
}

export function entryExists(folder: string, name: string): boolean {
  try {
    lstatSync(join(folder, name));
    return true;
  } catch (error) {
    if (errorCodeOf(error) === "ENOENT") return false;
    return true;
  }
}

export function readRunBytes(
  folder: string,
  name: string,
  limitBytes: number,
):
  | { readonly kind: "read"; readonly bytes: Uint8Array }
  | { readonly kind: "missing" }
  | { readonly kind: "unusable" } {
  const read = readBytes(folder, name, limitBytes);
  if (read.kind === "read") return { kind: "read", bytes: read.bytes };
  if (read.kind === "missing") return { kind: "missing" };
  return { kind: "unusable" };
}

export function readRunJson(
  folder: string,
  name: string,
  limitBytes: number,
):
  | {
      readonly kind: "read";
      readonly value: unknown;
      readonly bytes: Uint8Array;
    }
  | { readonly kind: "missing" }
  | { readonly kind: "unusable" } {
  const read = readRunBytes(folder, name, limitBytes);
  if (read.kind !== "read") return read;
  const parsed = parseStrictJson(read.bytes);
  return parsed.kind === "ok"
    ? { kind: "read", value: parsed.value, bytes: read.bytes }
    : { kind: "unusable" };
}

export function jsonRecordBytes(value: unknown): Uint8Array {
  return new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`);
}

export function removeRunEntry(folder: string, name: string): boolean {
  try {
    unlinkSync(join(folder, name));
    return true;
  } catch (error) {
    if (errorCodeOf(error) === "ENOENT") return true;
    return false;
  }
}

function bytesMatch(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  for (let index = 0; index < left.byteLength; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

export function removeRunBytes(
  folder: string,
  name: string,
  expectedBytes: Uint8Array,
  limitBytes: number,
): "removed" | "other-bytes" | "failed" {
  const current = readRunBytes(folder, name, limitBytes);
  if (current.kind === "missing") return "removed";
  if (current.kind === "unusable") return "failed";
  if (!bytesMatch(current.bytes, expectedBytes)) return "other-bytes";
  return removeRunEntry(folder, name) ? "removed" : "failed";
}
