import { existsSync } from "node:fs";
import { join } from "node:path";
import type { RunKey } from "../artifact/rules.ts";
import { sha256Of } from "../keep/rules.ts";
import {
  parsePictureBytes,
  pictureByteLimit,
} from "../shared/picture-bytes.ts";
import type {
  HandedInImageLook,
  HandedInImageResult,
  ImageCause,
  ImageLook,
  ImageResult,
} from "../shared/ports.ts";
import { parseNotSentRecord, refusalFromNotSent } from "./not-sent-rules.ts";
import { parseResultRecord } from "./result-rules.ts";
import {
  parseRequestRecord,
  requestContentFrom,
  type RequestRecord,
  type ResultRecord,
} from "./rules.ts";
import {
  checkRunFolder,
  entryExists,
  readRunBytes,
  readRunJson,
} from "./run-folder.ts";
import {
  commandLockPath,
  lockUnknownMessageFor,
  programLockPath,
  readDrawRun,
  readNext,
  type StudioLock,
} from "./studio-lock.ts";

const jsonByteLimit = 1024 * 1024;

export type DrawImageLook = Exclude<ImageLook, HandedInImageLook>;
export type DrawImageResult = Exclude<ImageResult, HandedInImageResult>;

function inDoubtLook(
  causeCode: string,
  message: string,
  sent: ImageCause["sent"] = true,
): DrawImageLook {
  return {
    kind: "in-doubt",
    causeCode,
    message,
    sent,
    paid: "unknown",
  };
}

function inDoubt(causeCode: string, message: string): DrawImageLook {
  return inDoubtLook(causeCode, message, true);
}

function lookFromDoneResult(
  runFolder: string,
  requestRecord: RequestRecord,
  outcome: Extract<ResultRecord["outcome"], { readonly kind: "done" }>,
): DrawImageLook {
  const content = requestContentFrom(requestRecord);
  if (content === undefined)
    return inDoubt(
      "result-unusable",
      `The request in ${runFolder} cannot be read.`,
    );
  const pictureRead = readRunBytes(runFolder, "picture.png", pictureByteLimit);
  if (
    pictureRead.kind !== "read" ||
    sha256Of(pictureRead.bytes) !== outcome.pictureSha256
  )
    return inDoubt(
      "picture-mismatch",
      `The picture in ${runFolder} is missing or does not match its result.`,
    );
  const parsedPicture = parsePictureBytes(pictureRead.bytes);
  if (!parsedPicture.ok)
    return inDoubt(
      "picture-mismatch",
      `The picture in ${runFolder} is not a usable PNG.`,
    );
  return {
    kind: "done",
    form: "drawn",
    image: parsedPicture.value,
    sent: content,
    usage: { usCents: outcome.costUsCents, costFrom: outcome.costFrom },
  };
}

function lookFromResult(
  runFolder: string,
  result: ResultRecord,
  requestRecord: RequestRecord,
): DrawImageLook {
  const { outcome } = result;
  switch (outcome.kind) {
    case "done":
      return lookFromDoneResult(runFolder, requestRecord, outcome);
    case "blocked":
      return {
        kind: "blocked",
        stage: outcome.stage,
        categories: outcome.categories,
      };
    case "failed":
      return {
        kind: "failed",
        causeCode: outcome.causeCode,
        message: outcome.message,
        sent: true,
        paid: outcome.paid,
        usage:
          outcome.costUsCents !== null
            ? { usCents: outcome.costUsCents, costFrom: "usage" }
            : null,
      };
    case "in-doubt":
      return inDoubt(outcome.causeCode, outcome.message);
    default: {
      const unhandled: never = outcome;
      return unhandled;
    }
  }
}

type ResultFiles =
  | {
      readonly ok: true;
      readonly result: ResultRecord;
      readonly request: RequestRecord;
    }
  | { readonly ok: false; readonly doubt: DrawImageLook };

function unusable(message: string): ResultFiles {
  return { ok: false, doubt: inDoubt("result-unusable", message) };
}

function readResultFiles(runFolder: string, run: RunKey): ResultFiles {
  const resultRead = readRunJson(runFolder, "result.json", jsonByteLimit);
  if (resultRead.kind !== "read")
    return unusable(`The result in ${runFolder} could not be read.`);
  const result = parseResultRecord(resultRead.value);
  if (result === undefined || result.run.text !== run.text)
    return unusable(
      `The result in ${runFolder} does not match Run ${run.text}.`,
    );
  const requestRead = readRunJson(runFolder, "request.json", jsonByteLimit);
  if (
    requestRead.kind !== "read" ||
    sha256Of(requestRead.bytes) !== result.requestSha256
  )
    return unusable(`The request in ${runFolder} does not match its result.`);
  const request = parseRequestRecord(requestRead.value);
  if (request === undefined || request.run.text !== run.text)
    return unusable(
      `The request in ${runFolder} is not valid for Run ${run.text}.`,
    );
  return { ok: true, result, request };
}

export function otherRequestInRun(
  runFolder: string,
  run: RunKey,
  requestSha256: string,
): boolean {
  const files = readResultFiles(runFolder, run);
  return files.ok && files.result.requestSha256 !== requestSha256;
}

function readVerifiedResult(
  runFolder: string,
  run: RunKey,
  expectedRequestSha256?: string,
): DrawImageLook {
  const files = readResultFiles(runFolder, run);
  if (!files.ok) return files.doubt;
  if (
    expectedRequestSha256 !== undefined &&
    files.result.requestSha256 !== expectedRequestSha256
  )
    return inDoubt(
      "result-unusable",
      `The result in ${runFolder} is for a different request.`,
    );
  return lookFromResult(runFolder, files.result, files.request);
}

type RunFolderState =
  | { readonly kind: "missing-root" }
  | {
      readonly kind: "unusable-folder";
      readonly message: string;
      readonly hasSent: boolean;
    }
  | { readonly kind: "result"; readonly answer: DrawImageLook }
  | { readonly kind: "sent-only"; readonly runFolder: string }
  | { readonly kind: "neither" };

export function readRunFolderState(
  picturesFolder: string,
  run: RunKey,
  expectedRequestSha256?: string,
): RunFolderState {
  const rootState = checkRunFolder(picturesFolder);
  const runFolder = join(picturesFolder, run.text);
  if (rootState === "missing") return { kind: "missing-root" };
  if (rootState === "refused")
    return {
      kind: "unusable-folder",
      message: `The pictures folder ${picturesFolder} cannot be used.`,
      hasSent: existsSync(join(runFolder, "sent")),
    };
  const folderState = checkRunFolder(runFolder);
  if (folderState === "missing") return { kind: "neither" };
  if (folderState === "refused")
    return {
      kind: "unusable-folder",
      message: `The Run folder ${runFolder} cannot be used.`,
      hasSent: existsSync(join(runFolder, "sent")),
    };
  const hasResult = entryExists(runFolder, "result.json");
  if (hasResult)
    return {
      kind: "result",
      answer: readVerifiedResult(runFolder, run, expectedRequestSha256),
    };
  if (entryExists(runFolder, "sent")) return { kind: "sent-only", runFolder };
  return { kind: "neither" };
}

function lookSentOnly(
  picturesFolder: string,
  run: RunKey,
  runFolder: string,
  locks: StudioLock,
): DrawImageLook {
  const programLock = locks.checkProgram(picturesFolder);
  if (programLock.status === "held") {
    const drawing = readDrawRun(picturesFolder);
    if (drawing.kind === "unreadable" || drawing.run.text === run.text)
      return { kind: "drawing" };
  }
  if (programLock.status === "unusable" || programLock.status === "unsupported")
    return inDoubt(
      "lock-unusable",
      lockUnknownMessageFor(
        programLockPath(picturesFolder),
        picturesFolder,
        programLock,
      ),
    );
  const second = readRunFolderState(picturesFolder, run);
  if (second.kind === "result") return second.answer;
  if (second.kind === "unusable-folder")
    return inDoubt("folder-unusable", second.message);
  return inDoubt(
    "no-result",
    `Run ${run.text} was sent, but no result was written in ${runFolder}.`,
  );
}

function lookByLock(
  picturesFolder: string,
  run: RunKey,
  locks: StudioLock,
  nowMilliseconds: number,
): DrawImageLook | null {
  const programLock = locks.checkProgram(picturesFolder);
  const commandLock = locks.checkCommand(picturesFolder);
  const named = readDrawRun(picturesFolder);
  const next = readNext(picturesFolder);
  const nextIsRun = next?.run.text === run.text;
  const runIsNamed =
    nextIsRun || (named.kind === "run" && named.run.text === run.text);
  if (
    (programLock.status === "held" &&
      (runIsNamed || named.kind === "unreadable")) ||
    (commandLock.status === "held" && runIsNamed) ||
    (nextIsRun && nowMilliseconds < next.goodUntilMilliseconds)
  )
    return { kind: "drawing" };
  for (const [lockPath, lock] of [
    [programLockPath(picturesFolder), programLock],
    [commandLockPath(picturesFolder), commandLock],
  ] as const)
    if (lock.status === "unusable" || lock.status === "unsupported")
      return inDoubtLook(
        "lock-unusable",
        lockUnknownMessageFor(lockPath, picturesFolder, lock),
        "unknown",
      );
  return null;
}

function lookNeither(
  picturesFolder: string,
  run: RunKey,
  locks: StudioLock,
  nowMilliseconds: number,
  attempt: number,
): DrawImageLook {
  const lockedLook = lookByLock(picturesFolder, run, locks, nowMilliseconds);
  if (lockedLook !== null) return lockedLook;
  const second = readRunFolderState(picturesFolder, run);
  if (second.kind === "missing-root" || second.kind === "neither")
    return { kind: "not-sent" };
  if (second.kind === "result") return second.answer;
  if (second.kind === "unusable-folder") return lookUnusableFolder(second);
  if (attempt === 0)
    return lookRunFolder(picturesFolder, run, locks, nowMilliseconds, 1);
  return inDoubt(
    "no-result",
    `Run ${run.text} was sent, but its files in ${join(picturesFolder, run.text)} keep changing.`,
  );
}

function lookUnusableFolder(
  state: Extract<RunFolderState, { readonly kind: "unusable-folder" }>,
): DrawImageLook {
  return inDoubtLook(
    "folder-unusable",
    state.message,
    state.hasSent ? true : "unknown",
  );
}

export function lookRunFolder(
  picturesFolder: string,
  run: RunKey,
  locks: StudioLock,
  nowMilliseconds: number,
  attempt = 0,
): DrawImageLook {
  const first = readRunFolderState(picturesFolder, run);
  switch (first.kind) {
    case "missing-root":
      return { kind: "not-sent" };
    case "unusable-folder":
      return lookUnusableFolder(first);
    case "result":
      return first.answer;
    case "sent-only":
      return lookSentOnly(picturesFolder, run, first.runFolder, locks);
    case "neither":
      return lookNeither(picturesFolder, run, locks, nowMilliseconds, attempt);
    default: {
      const unhandled: never = first;
      return unhandled;
    }
  }
}

export function readNotSentRefusal(
  picturesFolder: string,
  run: RunKey,
  requestSha256: string,
  goodUntilMilliseconds: number,
): DrawImageResult | null {
  const runFolder = join(picturesFolder, run.text);
  const read = readRunJson(runFolder, "unsent.json", jsonByteLimit);
  if (read.kind !== "read") return null;
  const record = parseNotSentRecord(read.value);
  if (
    record === undefined ||
    record.run.text !== run.text ||
    record.requestSha256 !== requestSha256 ||
    record.goodUntilMilliseconds !== goodUntilMilliseconds
  )
    return null;
  const { cause, repair } = refusalFromNotSent(record);
  return { kind: "refused", cause, repair };
}
