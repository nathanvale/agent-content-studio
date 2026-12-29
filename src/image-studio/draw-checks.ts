import { join } from "node:path";
import type { RunKey } from "../artifact/rules.ts";
import {
  jsonRecordBytes,
  removeRunEntry,
  tryWriteRunBytes,
} from "./run-folder.ts";
import type { DrawImageResult } from "./run-look.ts";
import {
  lockRefusalFor,
  drawRunEntryName,
  drawRunRecordJson,
  nextEntryName,
  programLockPath,
  readDrawRun,
  readNext,
  type StudioLock,
} from "./studio-lock.ts";

const anotherCommand: DrawImageResult = {
  kind: "refused",
  cause: "Another picture command is at work, so this command sent nothing.",
  repair:
    "Wait for the other picture command to finish, then run the same command again. It never sends the same request twice.",
};

export function answerOtherCommand(
  picturesFolder: string,
  run: RunKey,
  existingAnswer: () => DrawImageResult | null,
): DrawImageResult {
  const next = readNext(picturesFolder);
  const named = readDrawRun(picturesFolder);
  const existing = existingAnswer();
  if (existing !== null) return existing;
  return next?.run.text === run.text ||
    (named.kind === "run" && named.run.text === run.text)
    ? { kind: "drawing" }
    : anotherCommand;
}

function checkRepairedProgram(
  picturesFolder: string,
  locks: StudioLock,
): ReturnType<StudioLock["checkProgram"]> {
  const checked = locks.checkProgram(picturesFolder);
  if (checked.status !== "unusable" || checked.cause !== "replaced")
    return checked;
  const taken = locks.takeProgram(picturesFolder);
  if (taken.status !== "taken") return taken;
  taken.lock.release();
  return locks.checkProgram(picturesFolder);
}

function refusedByEntry(picturesFolder: string, name: string): DrawImageResult {
  const entryPath = join(picturesFolder, name);
  return {
    kind: "refused",
    cause: `The file ${entryPath} left by an earlier command could not be replaced, so this command sent nothing.`,
    repair: `Remove ${entryPath}, then run the same command again.`,
  };
}

export function startDraw(
  picturesFolder: string,
  run: RunKey,
  locks: StudioLock,
): DrawImageResult | null {
  const next = readNext(picturesFolder);
  if (!removeRunEntry(picturesFolder, nextEntryName))
    return refusedByEntry(picturesFolder, nextEntryName);
  const programLock = checkRepairedProgram(picturesFolder, locks);
  switch (programLock.status) {
    case "held": {
      const named = readDrawRun(picturesFolder);
      return next?.run.text === run.text ||
        named.kind === "unreadable" ||
        named.run.text === run.text
        ? { kind: "drawing" }
        : anotherCommand;
    }
    case "unusable":
    case "unsupported":
      return lockRefusalFor(
        programLockPath(picturesFolder),
        picturesFolder,
        programLock,
      );
    case "free":
    case "missing":
      return tryWriteRunBytes(
        picturesFolder,
        drawRunEntryName,
        jsonRecordBytes(drawRunRecordJson(run)),
      )
        ? null
        : refusedByEntry(picturesFolder, drawRunEntryName);
    default: {
      const unhandled: never = programLock;
      return unhandled;
    }
  }
}
