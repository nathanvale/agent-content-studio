import { chmodSync, lstatSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  takeFileLock,
  type FileLockCause,
  type HeldFileLock,
} from "agent-cli-kernel/file-lock";
import { writeRootedFile } from "agent-cli-kernel/rooted-file";
import { readBytes } from "../shared/read-bytes.ts";
import { parseStrictJson } from "../shared/strict-text.ts";
import {
  parseSpendingRecord,
  spendingRecordJson,
  type SpendingRecord,
} from "./record.ts";
import type { SpendingClock } from "./rules.ts";

const spendingFolderName = "spending";
const spendingFileName = "spending.json";
const spendingLockName = "spending.lock";
const spendingByteLimit = 8 * 1024 * 1024;
const lockWaitLimitMs = 2_000;
const lockRetryStepMs = 25;

export type SpendingErrorCode =
  | "DOMAIN_SPENDING_REFUSED"
  | "DOMAIN_SPENDING_UNREADABLE"
  | "DOMAIN_CHANGE_HELD";

type SpendingFailure = {
  readonly ok: false;
  readonly causeCode: SpendingErrorCode;
  readonly message: string;
};

export type SpendingResult<T> =
  | { readonly ok: true; readonly value: T }
  | SpendingFailure;

export function unreadableSpending(message: string): SpendingFailure {
  return { ok: false, causeCode: "DOMAIN_SPENDING_UNREADABLE", message };
}

export function refusedSpending(message: string): SpendingFailure {
  return { ok: false, causeCode: "DOMAIN_SPENDING_REFUSED", message };
}

function codeOf(error: unknown): string | undefined {
  const code: unknown = Reflect.get(Object(error), "code");
  return typeof code === "string" ? code : undefined;
}

function ensureSpendingFolder(catalogueRoot: string): SpendingResult<string> {
  const folder = join(catalogueRoot, spendingFolderName);
  try {
    mkdirSync(catalogueRoot, { recursive: true });
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const stat = lstatSync(folder);
    if (stat.isSymbolicLink())
      return unreadableSpending(
        `Spending folder ${folder} is a symbolic link and cannot be used.`,
      );
    if (!stat.isDirectory())
      return unreadableSpending(
        `Spending path ${folder} is not a folder and cannot be used.`,
      );
    chmodSync(folder, 0o700);
    return { ok: true, value: folder };
  } catch (error) {
    return unreadableSpending(
      `Spending folder ${folder} cannot be prepared (${codeOf(error) ?? "error"}).`,
    );
  }
}

function lockProblemMessage(
  lockPath: string,
  cause: FileLockCause | "unsupported",
  detail: string | undefined,
): string {
  if (cause === "replaced")
    return `Spending lock ${lockPath} was replaced, emptied or damaged. Make sure that no agent-content-studio command is running, delete that file, then run this command again.`;
  const suffix = detail === undefined ? "" : ` (${detail})`;
  return `Spending lock ${lockPath} cannot be used (${cause}${suffix}). Check permissions and ensure the state folder sits on a local disk.`;
}

export async function withSpendingLock<T>(
  catalogueRoot: string,
  clock: SpendingClock,
  signal: AbortSignal,
  work: (lock: HeldFileLock) => Promise<SpendingResult<T>>,
): Promise<SpendingResult<T>> {
  const folder = ensureSpendingFolder(catalogueRoot);
  if (!folder.ok) return folder;
  const lockPath = join(folder.value, spendingLockName);
  const startedAt = clock.now();
  for (;;) {
    const attempt = takeFileLock(lockPath);
    if (attempt.status === "taken") {
      try {
        return await work(attempt.lock);
      } finally {
        attempt.lock.release();
      }
    }
    if (attempt.status === "unusable")
      return unreadableSpending(
        lockProblemMessage(lockPath, attempt.cause, attempt.detail),
      );
    if (attempt.status === "unsupported")
      return unreadableSpending(
        lockProblemMessage(lockPath, "unsupported", attempt.detail),
      );
    const elapsed = clock.now() - startedAt;
    if (signal.aborted || elapsed >= lockWaitLimitMs)
      return {
        ok: false,
        causeCode: "DOMAIN_CHANGE_HELD",
        message: `Spending lock ${lockPath} is held by another command. Wait a moment and run this command again.`,
      };
    await clock.wait(
      Math.min(lockRetryStepMs, lockWaitLimitMs - elapsed),
      signal,
    );
  }
}

export function readSpendingRecord(
  catalogueRoot: string,
): SpendingResult<SpendingRecord | null> {
  const relPath = join(spendingFolderName, spendingFileName);
  const displayPath = `catalogue/${spendingFolderName}/${spendingFileName}`;
  const read = readBytes(catalogueRoot, relPath, spendingByteLimit);
  switch (read.kind) {
    case "missing":
      return { ok: true, value: null };
    case "locked":
    case "unopened":
      return unreadableSpending(
        `Spending file ${displayPath} cannot be read (${read.code}).`,
      );
    case "refused":
      return unreadableSpending(
        `Spending file ${displayPath} cannot be used: ${read.message}`,
      );
    case "read": {
      const json = parseStrictJson(read.bytes);
      if (json.kind !== "ok")
        return unreadableSpending(
          `Spending file ${displayPath} is damaged and is not valid UTF-8 JSON.`,
        );
      const parsed = parseSpendingRecord(json.value);
      if (parsed === undefined)
        return unreadableSpending(
          `Spending file ${displayPath} is damaged or has invalid fields.`,
        );
      return { ok: true, value: parsed };
    }
    default: {
      const unhandled: never = read;
      return unhandled;
    }
  }
}

export function writeSpendingRecord(
  catalogueRoot: string,
  record: SpendingRecord,
  lock: HeldFileLock,
): SpendingResult<true> {
  if (!lock.stillHeld())
    return {
      ok: false,
      causeCode: "DOMAIN_CHANGE_HELD",
      message:
        "Spending lock was lost before writing catalogue/spending/spending.json. Run this command again.",
    };
  const bytes = new TextEncoder().encode(
    `${JSON.stringify(spendingRecordJson(record), null, 2)}\n`,
  );
  if (bytes.length > spendingByteLimit)
    return unreadableSpending(
      `Spending file catalogue/spending/spending.json would grow over its limit of ${String(spendingByteLimit)} bytes, so it was not written.`,
    );
  const written = writeRootedFile(
    catalogueRoot,
    join(spendingFolderName, spendingFileName),
    bytes,
    { mode: 0o600 },
  );
  if (written.kind !== "written")
    return unreadableSpending(
      `Spending file catalogue/spending/spending.json could not be written (${written.kind}).`,
    );
  return { ok: true, value: true };
}
