import { join } from "node:path";
import {
  checkFileLock,
  takeFileLock,
  type CheckFileLockResult,
  type FileLockCause,
  type TakeFileLockResult,
} from "agent-cli-kernel/file-lock";
import type { RunKey } from "../artifact/rules.ts";
import { fieldOf, unknownFieldOf } from "../pack/rules.ts";
import { parseNextRecord, runKeyOf, type NextRecord } from "./rules.ts";
import { readRunJson } from "./run-folder.ts";

const commandLockName = "command.lock";
const programLockName = "program.lock";
export const drawRunEntryName = "drawing.json";
export const nextEntryName = "next.json";

const lockJsonByteLimit = 1024 * 1024;
const drawRunFields = ["version", "run"];

export type StudioLock = {
  readonly takeCommand: (picturesFolder: string) => TakeFileLockResult;
  readonly checkCommand: (picturesFolder: string) => CheckFileLockResult;
  readonly checkProgram: (picturesFolder: string) => CheckFileLockResult;
  readonly takeProgram: (picturesFolder: string) => TakeFileLockResult;
};

type LockProblem =
  | {
      readonly status: "unusable";
      readonly cause: FileLockCause;
      readonly detail?: string;
    }
  | { readonly status: "unsupported"; readonly detail: string };

type DrawRunRead =
  | { readonly kind: "run"; readonly run: RunKey }
  | { readonly kind: "unreadable" };

export function commandLockPath(picturesFolder: string): string {
  return join(picturesFolder, commandLockName);
}

export function programLockPath(picturesFolder: string): string {
  return join(picturesFolder, programLockName);
}

export const studioLock: StudioLock = {
  takeCommand: (picturesFolder) =>
    takeFileLock(commandLockPath(picturesFolder)),
  checkCommand: (picturesFolder) =>
    checkFileLock(commandLockPath(picturesFolder)),
  checkProgram: (picturesFolder) =>
    checkFileLock(programLockPath(picturesFolder)),
  takeProgram: (picturesFolder) =>
    takeFileLock(programLockPath(picturesFolder)),
};

export function drawRunRecordJson(run: RunKey): Record<string, unknown> {
  return { version: 1, run: run.text };
}

function parseDrawRun(raw: unknown): RunKey | undefined {
  if (
    unknownFieldOf(raw, drawRunFields) !== undefined ||
    fieldOf(raw, "version") !== 1
  )
    return undefined;
  return runKeyOf(fieldOf(raw, "run"));
}

export function readDrawRun(picturesFolder: string): DrawRunRead {
  const read = readRunJson(picturesFolder, drawRunEntryName, lockJsonByteLimit);
  if (read.kind !== "read") return { kind: "unreadable" };
  const run = parseDrawRun(read.value);
  return run === undefined ? { kind: "unreadable" } : { kind: "run", run };
}

export function readNext(picturesFolder: string): NextRecord | null {
  const read = readRunJson(picturesFolder, nextEntryName, lockJsonByteLimit);
  if (read.kind !== "read") return null;
  return parseNextRecord(read.value) ?? null;
}

function unusableLockCause(
  lockPath: string,
  picturesFolder: string,
  cause: FileLockCause,
  detail: string | undefined,
): { readonly cause: string; readonly repair: string } {
  switch (cause) {
    case "link":
      return {
        cause: `The lock file ${lockPath} is a symbolic or hard link`,
        repair: `Remove the link at ${lockPath}`,
      };
    case "not-a-plain-file":
      return {
        cause: `The lock path ${lockPath} is not a plain file`,
        repair: `Move ${lockPath} somewhere else`,
      };
    case "wrong-owner":
      return {
        cause: `The lock file ${lockPath} is owned by another account`,
        repair: `Give ${lockPath} back to your account`,
      };
    case "wrong-mode":
      return {
        cause: `The lock file ${lockPath} is open to other accounts`,
        repair: `Set ${lockPath} to mode 0600`,
      };
    case "folder-not-private":
      return {
        cause: `The pictures folder ${picturesFolder} is not a private 0700 folder owned by your account`,
        repair: `Make ${picturesFolder} a real 0700 folder owned by your account`,
      };
    case "replaced":
      return {
        cause: `The lock file ${lockPath} was replaced, emptied or damaged`,
        repair: `Make sure that no picture command or picture program is running, delete ${lockPath}`,
      };
    case "cannot-open":
      return {
        cause: `The lock file ${lockPath} could not be opened${detail === undefined ? "" : ` (${detail})`}`,
        repair: `Check that your account can open ${lockPath}`,
      };
    default: {
      const unhandled: never = cause;
      return unhandled;
    }
  }
}

function problemWords(
  lockPath: string,
  picturesFolder: string,
  problem: LockProblem,
): { readonly cause: string; readonly repair: string } {
  return problem.status === "unsupported"
    ? {
        cause: `The lock file ${lockPath} cannot work on this computer or disk (${problem.detail})`,
        repair: `Move ${picturesFolder} to a supported local disk`,
      }
    : unusableLockCause(
        lockPath,
        picturesFolder,
        problem.cause,
        problem.detail,
      );
}

export function lockRefusalFor(
  lockPath: string,
  picturesFolder: string,
  problem: LockProblem,
): {
  readonly kind: "refused";
  readonly cause: string;
  readonly repair: string;
} {
  const { cause, repair } = problemWords(lockPath, picturesFolder, problem);
  return {
    kind: "refused",
    cause: `${cause}, so this command sent nothing.`,
    repair: `${repair}, then run the same command again.`,
  };
}

export function lockUnknownMessageFor(
  lockPath: string,
  picturesFolder: string,
  problem: LockProblem,
): string {
  const { cause, repair } = problemWords(lockPath, picturesFolder, problem);
  return `${cause}. ${repair}.`;
}
