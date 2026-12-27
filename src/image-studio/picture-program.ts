import { join } from "node:path";
import { sha256Of } from "../keep/rules.ts";
import { resultFromAnswer, unknownOutcomeFor } from "./answer-rules.ts";
import { referencePictureFrom } from "./reference-pictures.ts";
import { resultRecordJson } from "./result-rules.ts";
import {
  answerByteLimit,
  parseNextRecord,
  parseRequestRecord,
  programKeyOf,
  programRequestFor,
  referenceByteLimit,
  type NextRecord,
  type ProgramRequestSent,
  type RequestRecord,
  type ResultRecord,
} from "./rules.ts";
import {
  checkRunFolder,
  createSentBytes,
  entryExists,
  jsonRecordBytes,
  readRunBytes,
  readRunJson,
  writeRunBytes,
} from "./run-folder.ts";

const jsonByteLimit = 1024 * 1024;
const exitWroteResult = 0;
const exitSentNothing = 3;
const exitUnexpected = 1;

type ProgramRequestAnswer = (
  url: string,
  init: RequestInit,
) => Promise<Response>;

type PictureProgramRequest = {
  readonly folder: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly signal: AbortSignal;
  readonly call: ProgramRequestAnswer;
};

type PreparedRun = {
  readonly next: NextRecord;
  readonly request: RequestRecord;
  readonly runFolder: string;
  readonly key: string;
  readonly referencePngs: readonly Uint8Array[];
};

function concatChunks(
  chunks: readonly Uint8Array[],
  total: number,
): Uint8Array {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

async function readBoundedBody(
  response: Response,
  limitBytes: number,
): Promise<{ readonly bytes: Uint8Array; readonly truncated: boolean }> {
  if (response.body === null)
    return { bytes: new Uint8Array(0), truncated: false };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const step = await reader.read();
      if (step.done) break;
      const chunk: unknown = step.value;
      if (!(chunk instanceof Uint8Array)) continue;
      total += chunk.byteLength;
      if (total > limitBytes) {
        await reader.cancel();
        return { bytes: new Uint8Array(0), truncated: true };
      }
      chunks.push(chunk);
    }
    return { bytes: concatChunks(chunks, total), truncated: false };
  } finally {
    reader.releaseLock();
  }
}

async function prepareReferences(
  runFolder: string,
  request: RequestRecord,
): Promise<readonly Uint8Array[] | null> {
  const referencePngs: Uint8Array[] = [];
  for (let index = 0; index < request.references.length; index += 1) {
    const reference = request.references[index];
    if (reference === undefined) return null;
    const raw = readRunBytes(runFolder, reference.file, referenceByteLimit);
    if (raw.kind !== "read") return null;
    if (sha256Of(raw.bytes) !== reference.sha256) return null;
    const prepared = await referencePictureFrom(raw.bytes);
    if (!prepared.ok) return null;
    writeRunBytes(runFolder, `ref-${String(index + 1)}.png`, prepared.bytes);
    referencePngs.push(prepared.bytes);
  }
  return referencePngs;
}

async function prepareRun(
  input: PictureProgramRequest,
): Promise<PreparedRun | null> {
  if (checkRunFolder(input.folder) !== "ok") return null;
  const nextRead = readRunJson(input.folder, "next.json", jsonByteLimit);
  if (nextRead.kind !== "read") return null;
  const next = parseNextRecord(nextRead.value);
  if (next === undefined) return null;
  const runFolder = join(input.folder, next.run.text);
  if (checkRunFolder(runFolder) !== "ok") return null;
  const requestRead = readRunJson(runFolder, "request.json", jsonByteLimit);
  if (requestRead.kind !== "read") return null;
  if (sha256Of(requestRead.bytes) !== next.requestSha256) return null;
  const request = parseRequestRecord(requestRead.value);
  if (request === undefined || request.run.text !== next.run.text) return null;
  const key = programKeyOf(input.env.OPENAI_API_KEY);
  if (key === undefined) return null;
  if (
    entryExists(runFolder, "sent") ||
    entryExists(runFolder, "result.json") ||
    input.signal.aborted
  )
    return null;
  const referencePngs = await prepareReferences(runFolder, request);
  if (referencePngs === null) return null;
  return { next, request, runFolder, key, referencePngs };
}

async function executeRequest(
  call: ProgramRequestAnswer,
  outgoing: ProgramRequestSent,
  limitMilliseconds: number,
  externalSignal: AbortSignal,
): Promise<{
  readonly openAiRequestId: string | null;
  readonly model: string | null;
  readonly outcome: ResultRecord["outcome"];
  readonly pictureBytes: Uint8Array | null;
}> {
  const controller = new AbortController();
  const stopState: { reason: "none" | "deadline" | "stopped" } = {
    reason: "none",
  };
  const onStop = () => {
    if (stopState.reason === "none") stopState.reason = "stopped";
    controller.abort();
  };
  const timer = setTimeout(() => {
    if (stopState.reason === "none") stopState.reason = "deadline";
    controller.abort();
  }, limitMilliseconds);
  externalSignal.addEventListener("abort", onStop, { once: true });
  try {
    if (externalSignal.aborted) onStop();
    const response = await call(outgoing.url, {
      method: "POST",
      headers: outgoing.headers,
      body: outgoing.bodyText,
      redirect: "error",
      signal: controller.signal,
    });
    const body = await readBoundedBody(response, answerByteLimit);
    return resultFromAnswer({
      status: response.status,
      requestIdHeader: response.headers.get("x-request-id"),
      bodyBytes: body.bytes,
      truncated: body.truncated,
    });
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    const failureReason =
      stopState.reason === "deadline"
        ? "no-answer"
        : stopState.reason === "stopped"
          ? "stopped"
          : "connection-lost";
    return {
      openAiRequestId: null,
      model: null,
      outcome: unknownOutcomeFor(failureReason),
      pictureBytes: null,
    };
  } finally {
    clearTimeout(timer);
    externalSignal.removeEventListener("abort", onStop);
  }
}

export async function runPictureProgram(
  input: PictureProgramRequest,
): Promise<number> {
  const prepared = await prepareRun(input);
  if (prepared === null) return exitSentNothing;
  const { next, request, runFolder, key, referencePngs } = prepared;
  if (
    entryExists(runFolder, "sent") ||
    entryExists(runFolder, "result.json") ||
    input.signal.aborted
  )
    return exitSentNothing;
  if (createSentBytes(runFolder) !== "created") return exitSentNothing;
  const outgoing = programRequestFor(request, referencePngs, key);
  const answer = await executeRequest(
    input.call,
    outgoing,
    next.deadlineMilliseconds,
    input.signal,
  );
  if (answer.outcome.kind === "done" && answer.pictureBytes !== null)
    writeRunBytes(runFolder, "picture.png", answer.pictureBytes);
  const record: ResultRecord = {
    version: 1,
    run: request.run,
    requestSha256: next.requestSha256,
    bodySha256: outgoing.bodySha256,
    promptSha256: outgoing.promptSha256,
    captionSha256: outgoing.captionSha256,
    referenceSha256s: outgoing.referenceSha256s,
    openAiRequestId: answer.openAiRequestId,
    model: answer.model,
    outcome: answer.outcome,
  };
  writeRunBytes(
    runFolder,
    "result.json",
    jsonRecordBytes(resultRecordJson(record)),
  );
  return exitWroteResult;
}

export async function runPictureProgramEntry(
  call: ProgramRequestAnswer,
  folder?: string,
  env?: Readonly<Record<string, string | undefined>>,
): Promise<number> {
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  try {
    const code = await runPictureProgram({
      folder: folder ?? process.cwd(),
      env: env ?? process.env,
      signal: controller.signal,
      call,
    });
    if (folder === undefined) process.exitCode = code;
    return code;
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    if (folder === undefined) process.exitCode = exitUnexpected;
    return exitUnexpected;
  } finally {
    process.off("SIGTERM", stop);
    process.off("SIGINT", stop);
  }
}
