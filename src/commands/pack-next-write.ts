import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { writeRootedFile } from "agent-cli-kernel/rooted-file";
import type { RootedWriteResult } from "agent-cli-kernel/rooted-file";
import { sha256Of } from "../keep/rules.ts";
import type { PackReference, Parsed } from "../pack/rules.ts";
import { readBytes } from "../shared/read-bytes.ts";
import { codeOf } from "../shared/remove-path.ts";
import { packByteLimit, refuse } from "./private-parts.ts";
import type { FolderPart } from "./private-parts.ts";

export type SourceVersion = {
  readonly part: FolderPart;
  readonly from: PackReference;
  readonly fromSha256: string;
};

export type NextVersion = SourceVersion & {
  readonly to: PackReference;
  readonly text: string;
  readonly mode: number;
};

export class NextProblem extends Error {}

const encoder = new TextEncoder();

export function jsonPathOf(part: FolderPart, reference: PackReference): string {
  return join(part, `${reference}.json`);
}

function sha256At(folder: string, path: string): string | null {
  const read = readBytes(folder, path, packByteLimit);
  return read.kind === "read" ? sha256Of(read.bytes) : null;
}

export function allNamesIn(
  folder: string,
  part: string,
): Parsed<readonly string[]> {
  try {
    return { ok: true, value: readdirSync(join(folder, part)) };
  } catch (error) {
    const code = codeOf(error);
    return code === "ENOENT"
      ? { ok: true, value: [] }
      : refuse(
          `The ${part} folder in the private folder cannot be read (${code ?? "error"})`,
          "Check that your user can open it, then run pack next plan again.",
        );
  }
}

export function partialWriteOf(
  folder: string,
  part: string,
  name: string,
  fileNames: readonly string[],
): string | undefined {
  try {
    const saved = lstatSync(join(folder, part, name));
    return saved.isFile() && saved.nlink === 2
      ? fileNames
          .filter((other) => other.startsWith(`.${name}.tmp-`))
          .find((other) => {
            const found = lstatSync(join(folder, part, other));
            return found.dev === saved.dev && found.ino === saved.ino;
          })
      : undefined;
  } catch (error) {
    if (codeOf(error) === undefined) throw error;
    return undefined;
  }
}

export function isPartialWrite(
  folder: string,
  part: string,
  name: string,
  fileNames: readonly string[],
): boolean {
  return partialWriteOf(folder, part, name, fileNames) !== undefined;
}

export function whyNotWritten(
  written: Exclude<RootedWriteResult, { readonly kind: "written" }>,
): string {
  switch (written.kind) {
    case "missing":
      return "its folder is missing";
    case "refused":
      return written.reason;
    case "failed":
      return written.code;
    case "unconfirmed":
      return `not confirmed at ${written.step}`;
    default: {
      const unhandled: never = written;
      return unhandled;
    }
  }
}

export function writeNextVersions(
  folder: string,
  files: readonly NextVersion[],
): void {
  for (const { part, to, text, mode } of files) {
    const path = jsonPathOf(part, to);
    const written = writeRootedFile(folder, path, encoder.encode(text), {
      mode,
      createOnly: true,
    });
    if (written.kind !== "written")
      throw new NextProblem(
        `${path} could not be saved (${whyNotWritten(written)})`,
      );
  }
}

export function hasNextVersions(
  folder: string,
  files: readonly NextVersion[],
): boolean {
  return files.every(
    ({ part, to, text }) =>
      sha256At(folder, jsonPathOf(part, to)) === sha256Of(encoder.encode(text)),
  );
}

export function changedVersions(
  folder: string,
  sources: readonly SourceVersion[],
): readonly SourceVersion[] {
  return sources.filter(
    ({ part, from, fromSha256 }) =>
      sha256At(folder, jsonPathOf(part, from)) !== fromSha256,
  );
}
