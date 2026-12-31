import { join } from "node:path";
import { sha256Of } from "../keep/rules.ts";
import { resultFromAnswer, unknownOutcomeFor } from "./answer-rules.ts";
import { referencePictureFrom } from "./reference-pictures.ts";
import { resultRecordJson } from "./result-rules.ts";
import {
  answerByteLimit,
  credentialKeyOf,
  nextGoodAt,
  parseNextRecord,
  parseRequestRecord,
  programRequestFor,
  referenceByteLimit,
  type NextRecord,
  type ProgramRequestSent,
  type RequestRecord,
  type ResultOutcome,
  type ResultRecord,
} from "./rules.ts";
import {
  checkRunFolder,
  createSentBytes,
  entryExists,
  jsonRecordBytes,
  readRunBytes,
  readRunJson,
  tryWriteRunBytes,
  writeRunBytes,
} from "./run-folder.ts";
import { notSentRecordJson, type NotSentCauseCode } from "./not-sent-rules.ts";
import {
  drawRunEntryName,
  drawRunRecordJson,
  nextEntryName,
  studioLock,
} from "./studio-lock.ts";
import { yesMatchesRequest } from "./yes-rules.ts";

const jsonByteLimit = 1024 * 1024;
const exitWroteResult = 0;
const exitSentNothing = 3;

type ProgramCall = (url: string, init: RequestInit) => Promise<Response>;

type PictureProgramRequest = {
  readonly folder: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly signal: AbortSignal;
  readonly call: ProgramCall;
  readonly now: () => number;
};

type PreparedRun = {
  readonly next: NextRecord;
  readonly request: RequestRecord;
  readonly runFolder: string;
  readonly key: string;
  readonly referencePngs: readonly Uint8Array[];
};

function recordNotSent(
  runFolder: string,
  next: NextRecord,
  causeCode: NotSentCauseCode,
  reference: number | null,
): void {
  if (entryExists(runFolder, "sent") || entryExists(runFolder, "result.json"))
    return;
  tryWriteRunBytes(
    runFolder,
    "unsent.json",
    jsonRecordBytes(
      notSentRecordJson({
        version: 1,
        run: next.run,
        requestSha256: next.requestSha256,
        goodUntilMilliseconds: next.goodUntilMilliseconds,
        causeCode,
        reference,
      }),
    ),
  );
}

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
): Promise<
  | { readonly ok: true; readonly referencePngs: readonly Uint8Array[] }
  | { readonly ok: false; readonly reference: number }
> {
  const referencePngs: Uint8Array[] = [];
  for (let index = 0; index < request.references.length; index += 1) {
    const place = index + 1;
    const reference = request.references[index];
    if (reference === undefined) return { ok: false, reference: place };
    const raw = readRunBytes(runFolder, reference.file, referenceByteLimit);
    if (raw.kind !== "read") return { ok: false, reference: place };
    if (sha256Of(raw.bytes) !== reference.sha256)
      return { ok: false, reference: place };
    const prepared = await referencePictureFrom(raw.bytes);
    if (!prepared.ok) return { ok: false, reference: place };
    writeRunBytes(runFolder, `ref-${String(place)}.png`, prepared.bytes);
    referencePngs.push(prepared.bytes);
  }
  return { ok: true, referencePngs };
}

function loadVerifiedRequest(
  runFolder: string,
  next: NextRecord,
): RequestRecord | null {
  const requestRead = readRunJson(runFolder, "request.json", jsonByteLimit);
  const request =
    requestRead.kind === "read" &&
    sha256Of(requestRead.bytes) === next.requestSha256
      ? parseRequestRecord(requestRead.value)
      : undefined;
  if (request === undefined || request.run.text !== next.run.text) {
    recordNotSent(runFolder, next, "request-unusable", null);
    return null;
  }
  const yesRead = readRunBytes(runFolder, "yes.json", jsonByteLimit);
  if (
    yesRead.kind !== "read" ||
    !yesMatchesRequest(yesRead.bytes, next.yesSha256, request)
  ) {
    recordNotSent(runFolder, next, "yes-unusable", null);
    return null;
  }
  return request;
}

async function prepareRun(
  input: PictureProgramRequest,
  next: NextRecord,
): Promise<PreparedRun | null> {
  const runFolder = join(input.folder, next.run.text);
  if (checkRunFolder(runFolder) !== "ok") return null;
  if (entryExists(runFolder, "sent") || entryExists(runFolder, "result.json"))
    return null;
  if (input.signal.aborted) {
    recordNotSent(runFolder, next, "stopped-before-sending", null);
    return null;
  }
  if (!nextGoodAt(next.goodUntilMilliseconds, input.now())) {
    recordNotSent(runFolder, next, "too-old", null);
    return null;
  }
  const request = loadVerifiedRequest(runFolder, next);
  if (request === null) return null;
  const key = credentialKeyOf(input.env.OPENAI_API_KEY);
  if (key === undefined) {
    recordNotSent(runFolder, next, "key-unusable", null);
    return null;
  }
  const preparedRefs = await prepareReferences(runFolder, request);
  if (!preparedRefs.ok) {
    recordNotSent(
      runFolder,
      next,
      "reference-unusable",
      preparedRefs.reference,
    );
    return null;
  }
  return {
    next,
    request,
    runFolder,
    key,
    referencePngs: preparedRefs.referencePngs,
  };
}

async function executeRequest(
  call: ProgramCall,
  outgoing: ProgramRequestSent,
  limitMilliseconds: number,
  externalSignal: AbortSignal,
): Promise<{
  readonly openAiRequestId: string | null;
  readonly model: string | null;
  readonly outcome: ResultRecord["outcome"];
  readonly pictureBytes: Uint8Array | null;
  readonly unusableBytes: Uint8Array | null;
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
      unusableBytes: null,
    };
  } finally {
    clearTimeout(timer);
    externalSignal.removeEventListener("abort", onStop);
  }
}

function keepUnusable(
  runFolder: string,
  outcome: ResultOutcome,
  bytes: Uint8Array | null,
): ResultOutcome {
  if (outcome.kind !== "failed" || bytes === null) return outcome;
  const kept = tryWriteRunBytes(runFolder, "unusable.png", bytes);
  return {
    ...outcome,
    message: kept
      ? `${outcome.message} The file it sent is kept at ${join(runFolder, "unusable.png")}.`
      : `${outcome.message} The file it sent could not be saved.`,
  };
}

export async function runPictureProgram(
  input: PictureProgramRequest,
): Promise<number> {
  if (checkRunFolder(input.folder) !== "ok") return exitSentNothing;
  const locked = studioLock.takeProgram(input.folder);
  if (locked.status !== "taken") return exitSentNothing;
  const { lock } = locked;
  try {
    const nextRead = readRunJson(input.folder, nextEntryName, jsonByteLimit);
    if (nextRead.kind !== "read") return exitSentNothing;
    const next = parseNextRecord(nextRead.value);
    if (next === undefined) return exitSentNothing;
    if (
      !tryWriteRunBytes(
        input.folder,
        drawRunEntryName,
        jsonRecordBytes(drawRunRecordJson(next.run)),
      )
    )
      return exitSentNothing;
    const prepared = await prepareRun(input, next);
    if (prepared === null) return exitSentNothing;
    const { request, runFolder, key, referencePngs } = prepared;
    if (entryExists(runFolder, "sent") || entryExists(runFolder, "result.json"))
      return exitSentNothing;
    if (input.signal.aborted) {
      recordNotSent(runFolder, next, "stopped-before-sending", null);
      return exitSentNothing;
    }
    if (!nextGoodAt(next.goodUntilMilliseconds, input.now())) {
      recordNotSent(runFolder, next, "too-old", null);
      return exitSentNothing;
    }
    if (!lock.stillHeld()) {
      recordNotSent(runFolder, next, "lock-lost", null);
      return exitSentNothing;
    }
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
    const outcome = keepUnusable(
      runFolder,
      answer.outcome,
      answer.unusableBytes,
    );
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
      outcome,
    };
    writeRunBytes(
      runFolder,
      "result.json",
      jsonRecordBytes(resultRecordJson(record)),
    );
    return exitWroteResult;
  } finally {
    lock.release();
  }
}

export async function runPictureProgramEntry(
  call: ProgramCall,
  folder?: string,
  env?: Readonly<Record<string, string | undefined>>,
  now: () => number = Date.now,
): Promise<number> {
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  try {
    return await runPictureProgram({
      folder: folder ?? process.cwd(),
      env: env ?? process.env,
      signal: controller.signal,
      call,
      now,
    });
  } catch (error) {
    throw new Error(
      `The picture program stopped before it could save its result (${error instanceof Error ? error.name : "unknown"})`,
      { cause: error },
    );
  } finally {
    process.off("SIGTERM", stop);
    process.off("SIGINT", stop);
  }
}
