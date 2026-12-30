import { lstatSync, readdirSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import type { RunKey } from "../artifact/rules.ts";
import type { ImageRemoveAnswer } from "../shared/ports.ts";
import { codeOf, removePlainPath } from "../shared/remove-path.ts";
import type { PathRemoveAnswer } from "../shared/remove-path.ts";
import { checkRunFolder, readRunBytes } from "./run-folder.ts";
import {
  commandLockPath,
  drawRunEntryName,
  lockRefusalFor,
  nextEntryName,
  programLockPath,
  readDrawRun,
  readNext,
  type StudioLock,
} from "./studio-lock.ts";

const knownRunFileNames = new Set([
  "request.json",
  "yes.json",
  "sent",
  "result.json",
  "picture.png",
  "unsent.json",
  "given-1",
  "given-2",
  "given-3",
  "given-4",
  "ref-1.png",
  "ref-2.png",
  "ref-3.png",
  "ref-4.png",
]);

function isKnownRunEntry(name: string): boolean {
  if (knownRunFileNames.has(name)) return true;
  if (!name.startsWith(".")) return false;
  for (const known of knownRunFileNames) {
    if (name.startsWith(`.${known}.tmp-`)) return true;
  }
  return false;
}

function clearPointerFiles(
  picturesFolder: string,
  run: RunKey,
  left: string[],
): PathRemoveAnswer {
  const pointers = [
    { name: drawRunEntryName, holdsRun: isDrawing(picturesFolder, run) },
    {
      name: nextEntryName,
      holdsRun: readNext(picturesFolder)?.run.text === run.text,
    },
  ];
  let changed = false;
  for (const { name, holdsRun } of pointers) {
    if (!holdsRun) continue;
    const removed = removePlainPath(join(picturesFolder, name));
    if (!removed.ok) return removed;
    changed = changed || removed.changed;
  }
  for (const name of partialPointersIn(picturesFolder)) {
    const partial = partialPointerRun(picturesFolder, name);
    if (!partial.readable) left.push(join(picturesFolder, name));
    if (partial.run !== run.text) continue;
    const removed = removePlainPath(join(picturesFolder, name));
    if (!removed.ok) return removed;
    changed = changed || removed.changed;
  }
  return { ok: true, changed };
}

function partialPointersIn(picturesFolder: string): readonly string[] {
  return readdirSync(picturesFolder).filter((name) =>
    [drawRunEntryName, nextEntryName].some((pointer) =>
      name.startsWith(`.${pointer}.tmp-`),
    ),
  );
}

const pointerByteLimit = 1024 * 1024;
const pointerRun = /"run"\s*:\s*"([^"\\]*)"/;

function partialPointerRun(
  picturesFolder: string,
  name: string,
): { readonly readable: boolean; readonly run?: string | undefined } {
  const read = readRunBytes(picturesFolder, name, pointerByteLimit);
  if (read.kind === "unusable") return { readable: false };
  if (read.kind === "missing") return { readable: true };
  const found = pointerRun.exec(Buffer.from(read.bytes).toString("latin1"));
  return { readable: true, run: found?.[1] };
}

function isDrawing(picturesFolder: string, run: RunKey): boolean {
  const drawing = readDrawRun(picturesFolder);
  return drawing.kind === "run" && drawing.run.text === run.text;
}

type RunFolderNames =
  | { readonly kind: "listed"; readonly names: readonly string[] }
  | { readonly kind: "missing" }
  | Extract<ImageRemoveAnswer, { readonly kind: "refused" }>;

function listRunFolder(runFolder: string): RunFolderNames {
  try {
    const stat = lstatSync(runFolder);
    if (stat.isSymbolicLink() || !stat.isDirectory())
      return {
        kind: "refused",
        path: runFolder,
        cause: `${runFolder} is a symbolic link or not a folder, so it was not followed`,
        repair: `Inspect ${runFolder} by hand, then run the same meme remove command again.`,
      };
    return { kind: "listed", names: readdirSync(runFolder).toSorted() };
  } catch (error) {
    const code = codeOf(error);
    if (code === "ENOENT") return { kind: "missing" };
    return {
      kind: "refused",
      path: runFolder,
      cause: `Could not list ${runFolder} (${code ?? "error"})`,
      repair: `Check permissions on ${runFolder}, then run the same meme remove command again.`,
    };
  }
}

function removeEmptyFolder(
  runFolder: string,
): Extract<ImageRemoveAnswer, { readonly kind: "refused" }> | null {
  try {
    rmdirSync(runFolder);
    return null;
  } catch (error) {
    const code = codeOf(error);
    if (code === "ENOENT") return null;
    return {
      kind: "refused",
      path: runFolder,
      cause: `Could not remove empty Run folder ${runFolder} (${code ?? "error"})`,
      repair: `Check ${runFolder}, then run the same meme remove command again.`,
    };
  }
}

function emptyRunFolder(
  runFolder: string,
  pointersChanged: boolean,
  unreadable: readonly string[],
): ImageRemoveAnswer {
  const listed = listRunFolder(runFolder);
  if (listed.kind === "refused") return listed;
  if (listed.kind === "missing")
    return pointersChanged || unreadable.length > 0
      ? { kind: "cleared", left: unreadable }
      : { kind: "missing" };
  const left: string[] = [];
  for (const name of listed.names) {
    const entryPath = join(runFolder, name);
    if (!isKnownRunEntry(name)) {
      left.push(entryPath);
      continue;
    }
    const removed = removePlainPath(entryPath);
    if (!removed.ok) return refusedBy(removed);
  }
  const problem = left.length === 0 ? removeEmptyFolder(runFolder) : null;
  return problem ?? { kind: "cleared", left: [...left, ...unreadable] };
}

function refusedBy({
  path,
  cause,
  repair,
}: Extract<PathRemoveAnswer, { readonly ok: false }>): ImageRemoveAnswer {
  return { kind: "refused", path, cause, repair };
}

export function removeRunFolder(
  picturesFolder: string,
  run: RunKey,
  locks: StudioLock,
): ImageRemoveAnswer {
  const rootState = checkRunFolder(picturesFolder);
  if (rootState === "missing") return { kind: "missing" };
  if (rootState === "refused")
    return {
      kind: "refused",
      path: picturesFolder,
      cause: `The pictures folder ${picturesFolder} is not a private 0700 folder.`,
      repair: `Make ${picturesFolder} a real 0700 folder, then run the same meme remove command again.`,
    };
  const cmdLock = locks.takeCommand(picturesFolder);
  if (cmdLock.status === "held")
    return {
      kind: "busy",
      cause: "Another picture command holds the image Studio lock.",
      repair:
        "Wait for the other picture command to finish, then run the same meme remove command again.",
    };
  if (cmdLock.status === "unusable" || cmdLock.status === "unsupported") {
    const path = commandLockPath(picturesFolder);
    const problem = lockRefusalFor(path, picturesFolder, cmdLock);
    return {
      kind: "refused",
      path,
      cause: problem.cause,
      repair: problem.repair,
    };
  }
  try {
    const progLock = locks.takeProgram(picturesFolder);
    if (progLock.status === "held")
      return {
        kind: "busy",
        cause: "The image Studio is currently drawing a picture.",
        repair:
          "Wait for the picture to finish drawing, then run the same meme remove command again.",
      };
    if (progLock.status === "unusable" || progLock.status === "unsupported") {
      const path = programLockPath(picturesFolder);
      const problem = lockRefusalFor(path, picturesFolder, progLock);
      return {
        kind: "refused",
        path,
        cause: problem.cause,
        repair: problem.repair,
      };
    }
    try {
      const unreadable: string[] = [];
      const pointers = clearPointerFiles(picturesFolder, run, unreadable);
      if (!pointers.ok) return refusedBy(pointers);
      return emptyRunFolder(
        join(picturesFolder, run.text),
        pointers.changed,
        unreadable,
      );
    } finally {
      progLock.lock.release();
    }
  } finally {
    cmdLock.lock.release();
  }
}
