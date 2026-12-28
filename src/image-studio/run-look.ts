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

const jsonByteLimit = 1024 * 1024;

export type DrawImageLook = Exclude<ImageLook, HandedInImageLook>;
export type DrawImageResult = Exclude<ImageResult, HandedInImageResult>;

function inDoubt(causeCode: string, message: string): DrawImageLook {
  return {
    kind: "in-doubt",
    causeCode,
    message,
    sent: true,
    paid: "unknown",
  };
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

export function inspectRunFolder(
  picturesFolder: string,
  run: RunKey,
  expectedRequestSha256?: string,
): DrawImageLook {
  const rootState = checkRunFolder(picturesFolder);
  if (rootState === "missing") return { kind: "not-sent" };
  if (rootState === "refused")
    return inDoubt(
      "folder-unusable",
      `The pictures folder ${picturesFolder} cannot be used.`,
    );
  const runFolder = join(picturesFolder, run.text);
  const folderState = checkRunFolder(runFolder);
  if (folderState === "missing") return { kind: "not-sent" };
  if (folderState === "refused")
    return inDoubt(
      "folder-unusable",
      `The Run folder ${runFolder} cannot be used.`,
    );
  const hasSent = entryExists(runFolder, "sent");
  const hasResult = entryExists(runFolder, "result.json");
  if (!hasSent && !hasResult) return { kind: "not-sent" };
  if (!hasResult)
    return inDoubt(
      "no-result",
      `Run ${run.text} was sent, but no result was written in ${runFolder}.`,
    );
  return readVerifiedResult(runFolder, run, expectedRequestSha256);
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
