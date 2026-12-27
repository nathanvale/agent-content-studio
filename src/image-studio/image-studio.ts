import { join } from "node:path";
import type { RunKey } from "../artifact/rules.ts";
import type { ImageRequest } from "../concept/rules.ts";
import { sha256Of } from "../keep/rules.ts";
import {
  parsePictureBytes,
  pictureByteLimit,
} from "../shared/picture-bytes.ts";
import type {
  CredentialsPort,
  HandedInImageLook,
  HandedInImageResult,
  ImageLook,
  ImageResult,
  ImageStudioPort,
  ProgramRunResult,
} from "../shared/ports.ts";
import { parseResultRecord } from "./result-rules.ts";
import {
  checkStudioLimits,
  nextRecordJson,
  parseRequestRecord,
  referenceByteLimit,
  referenceLimit,
  requestContentFrom,
  requestRecordFrom,
  requestRecordJson,
  studioCostUsCents,
  studioLimits,
  type ResultRecord,
  type StudioLimits,
} from "./rules.ts";
import {
  checkRunFolder,
  entryExists,
  jsonRecordBytes,
  makeRunFolder,
  readRunBytes,
  readRunJson,
  writeRunBytes,
} from "./run-folder.ts";

const jsonByteLimit = 1024 * 1024;

type DrawStudioCapabilities = Extract<
  ImageStudioPort["capabilities"],
  { readonly kind: "draw" }
>;
type DrawImageLook = Exclude<ImageLook, HandedInImageLook>;
type DrawImageResult = Exclude<ImageResult, HandedInImageResult>;

type PictureProgramStudioSettings = {
  readonly picturesFolder: string;
  readonly credentials: CredentialsPort;
  readonly program: string;
  readonly credential: string;
  readonly limits?: StudioLimits;
};

function inDoubt(causeCode: string, message: string): DrawImageLook {
  return {
    kind: "in-doubt",
    causeCode,
    message,
    sent: true,
    paid: "unknown",
  };
}

function refused(cause: string, repair: string): DrawImageResult {
  return { kind: "refused", cause, repair };
}

function lookFromDoneResult(
  runFolder: string,
  run: RunKey,
  result: ResultRecord,
  outcome: Extract<ResultRecord["outcome"], { readonly kind: "done" }>,
): DrawImageLook {
  const requestRead = readRunJson(runFolder, "request.json", jsonByteLimit);
  if (
    requestRead.kind !== "read" ||
    sha256Of(requestRead.bytes) !== result.requestSha256
  )
    return inDoubt(
      "result-unusable",
      `The request in ${runFolder} does not match its result.`,
    );
  const requestRecord = parseRequestRecord(requestRead.value);
  if (requestRecord === undefined || requestRecord.run.text !== run.text)
    return inDoubt(
      "result-unusable",
      `The request in ${runFolder} is not valid for Run ${run.text}.`,
    );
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
    usage: { usCents: outcome.costUsCents },
  };
}

function lookFromResult(
  runFolder: string,
  run: RunKey,
  result: ResultRecord,
): DrawImageLook {
  const { outcome } = result;
  switch (outcome.kind) {
    case "done":
      return lookFromDoneResult(runFolder, run, result, outcome);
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
            ? { usCents: outcome.costUsCents }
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

function wasForAnotherRequest(
  runFolder: string,
  requestSha256: string,
): boolean {
  const resultRead = readRunJson(runFolder, "result.json", jsonByteLimit);
  const result =
    resultRead.kind === "read"
      ? parseResultRecord(resultRead.value)
      : undefined;
  if (result !== undefined) return result.requestSha256 !== requestSha256;
  const stored = readRunBytes(runFolder, "request.json", jsonByteLimit);
  return stored.kind === "read" && sha256Of(stored.bytes) !== requestSha256;
}

function inspectRunFolder(picturesFolder: string, run: RunKey): DrawImageLook {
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
  const resultRead = readRunJson(runFolder, "result.json", jsonByteLimit);
  if (resultRead.kind !== "read")
    return inDoubt(
      "result-unusable",
      `The result in ${runFolder} could not be read.`,
    );
  const result = parseResultRecord(resultRead.value);
  if (result === undefined || result.run.text !== run.text)
    return inDoubt(
      "result-unusable",
      `The result in ${runFolder} does not match Run ${run.text}.`,
    );
  return lookFromResult(runFolder, run, result);
}

function validateRequest(request: ImageRequest): DrawImageResult | null {
  if (request.references.length > referenceLimit)
    return refused(
      `The request has ${String(request.references.length)} reference pictures, over the limit of ${String(referenceLimit)}.`,
      `Pass at most ${String(referenceLimit)} reference pictures.`,
    );
  for (const reference of request.references) {
    if (reference.bytes.length > referenceByteLimit)
      return refused(
        "A reference picture is larger than the 10 MiB limit.",
        "Use reference pictures smaller than 10 MiB.",
      );
    if (sha256Of(reference.bytes) !== reference.sha256)
      return refused(
        "A reference picture does not match its SHA-256 digest.",
        "Check the reference picture bytes and digest, then try again.",
      );
  }
  const record = requestRecordFrom(request);
  if (parseRequestRecord(requestRecordJson(record)) === undefined)
    return refused(
      "The image request has invalid fields.",
      "Check caption, prompt, size, quality and references, then try again.",
    );
  return null;
}

export class PictureProgramStudio implements ImageStudioPort {
  readonly capabilities: DrawStudioCapabilities = {
    kind: "draw",
    studio: "openai",
    estimateUsCents: {
      "1024x1024": studioCostUsCents,
      "1024x1536": studioCostUsCents,
      "1536x1024": studioCostUsCents,
    },
  };
  private readonly picturesFolder: string;
  private readonly credentials: CredentialsPort;
  private readonly program: string;
  private readonly credential: string;
  private readonly limits: StudioLimits;
  private readonly activeRuns = new Set<string>();

  constructor(settings: PictureProgramStudioSettings) {
    this.picturesFolder = settings.picturesFolder;
    this.credentials = settings.credentials;
    this.program = settings.program;
    this.credential = settings.credential;
    this.limits = settings.limits ?? studioLimits;
  }

  look(run: RunKey): Promise<DrawImageLook> {
    if (this.activeRuns.has(run.text))
      return Promise.resolve({ kind: "drawing" });
    return Promise.resolve(inspectRunFolder(this.picturesFolder, run));
  }

  async draw(
    request: ImageRequest,
    signal: AbortSignal,
  ): Promise<DrawImageResult> {
    const limitsCheck = checkStudioLimits(this.limits);
    if (!limitsCheck.ok) return refused(limitsCheck.cause, limitsCheck.repair);
    const requestError = validateRequest(request);
    if (requestError !== null) return requestError;
    if (this.activeRuns.has(request.run.text)) return { kind: "drawing" };
    const requestBytes = jsonRecordBytes(
      requestRecordJson(requestRecordFrom(request)),
    );
    const requestSha256 = sha256Of(requestBytes);
    const existing = this.existingAnswer(request.run, requestSha256);
    if (existing !== null) return existing;
    if (signal.aborted) return { kind: "not-sent" };
    const staged = this.stageOrRefuse(request, requestBytes, requestSha256);
    if (staged !== null) return staged;
    const outcome = await this.invokeProgram(request.run, signal);
    return this.finishDraw(request.run, outcome, signal);
  }

  private existingAnswer(
    run: RunKey,
    requestSha256: string,
  ): DrawImageResult | null {
    const runFolder = join(this.picturesFolder, run.text);
    const folderState = checkRunFolder(runFolder);
    if (
      folderState === "missing" ||
      (!entryExists(runFolder, "sent") &&
        !entryExists(runFolder, "result.json"))
    )
      return null;
    if (
      folderState === "refused" ||
      !wasForAnotherRequest(runFolder, requestSha256)
    )
      return inspectRunFolder(this.picturesFolder, run);
    return refused(
      `Run ${run.text} was already used for a different request.`,
      "Start a new Run with a new Run key.",
    );
  }

  private stageOrRefuse(
    request: ImageRequest,
    requestBytes: Uint8Array,
    requestSha256: string,
  ): DrawImageResult | null {
    try {
      return this.stageRunFiles(request, requestBytes, requestSha256);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      const runFolder = join(this.picturesFolder, request.run.text);
      return refused(
        `The request for Run ${request.run.text} could not be saved, so nothing was sent. ${error.message}`,
        `Check that ${runFolder} can be written and the disk has space, then run the same command again.`,
      );
    }
  }

  private stageRunFiles(
    request: ImageRequest,
    requestBytes: Uint8Array,
    requestSha256: string,
  ): DrawImageResult | null {
    if (!makeRunFolder(this.picturesFolder))
      return refused(
        `The pictures folder ${this.picturesFolder} is not a private folder.`,
        `Make ${this.picturesFolder} a real 0700 folder, then try again.`,
      );
    const runFolder = join(this.picturesFolder, request.run.text);
    if (!makeRunFolder(runFolder))
      return refused(
        `The Run folder ${runFolder} is not a private folder.`,
        `Make ${runFolder} a real 0700 folder, then try again.`,
      );
    for (let index = 0; index < request.references.length; index += 1) {
      const reference = request.references[index];
      if (reference !== undefined)
        writeRunBytes(runFolder, `given-${String(index + 1)}`, reference.bytes);
    }
    writeRunBytes(runFolder, "request.json", requestBytes);
    writeRunBytes(
      this.picturesFolder,
      "next.json",
      jsonRecordBytes(
        nextRecordJson({
          version: 1,
          run: request.run,
          requestSha256,
          deadlineMilliseconds: this.limits.programMilliseconds,
        }),
      ),
    );
    return null;
  }

  private async invokeProgram(
    run: RunKey,
    signal: AbortSignal,
  ): Promise<ProgramRunResult> {
    this.activeRuns.add(run.text);
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    const timer = setTimeout(
      () => controller.abort(),
      this.limits.studioMilliseconds,
    );
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      return await this.credentials.runProgram({
        program: this.program,
        credential: this.credential,
        longerThanMilliseconds: this.limits.programMilliseconds,
        signal: controller.signal,
      });
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      return {
        kind: "refused",
        cause: "The Credentials step broke before the picture program ended.",
        repair: "Check the Credentials setup, then run the same command again.",
      };
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      this.activeRuns.delete(run.text);
    }
  }

  private finishDraw(
    run: RunKey,
    outcome: ProgramRunResult,
    signal: AbortSignal,
  ): DrawImageResult {
    const looked = inspectRunFolder(this.picturesFolder, run);
    if (looked.kind !== "not-sent") return looked;
    if (outcome.kind === "missing")
      return refused(
        `Credential ${outcome.credential} is missing.`,
        `Store the ${outcome.credential} Credential, then run the same command again.`,
      );
    if (outcome.kind === "refused")
      return refused(outcome.cause, outcome.repair);
    if (signal.aborted) return { kind: "not-sent" };
    return refused(
      `The picture program stopped before sending Run ${run.text}.`,
      "Check the inputs and Credentials setup, then run the same command again.",
    );
  }
}
