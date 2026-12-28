import { join } from "node:path";
import type { RunKey } from "../artifact/rules.ts";
import type { ImageRequest } from "../concept/rules.ts";
import { sha256Of } from "../keep/rules.ts";
import type {
  CredentialsPort,
  ImageStudioPort,
  ImageYes,
  ProgramRunResult,
} from "../shared/ports.ts";
import {
  checkStudioLimits,
  nextGoodForLimit,
  nextRecordJson,
  parseRequestRecord,
  referenceByteLimit,
  referenceLimit,
  requestRecordFrom,
  requestRecordJson,
  studioCostUsCents,
  studioLimits,
  type RequestRecord,
  type StudioLimits,
} from "./rules.ts";
import {
  checkRunFolder,
  entryExists,
  jsonRecordBytes,
  makeRunFolder,
  writeRunBytes,
} from "./run-folder.ts";
import {
  inspectRunFolder,
  otherRequestInRun,
  readNotSentRefusal,
  type DrawImageLook,
  type DrawImageResult,
} from "./run-look.ts";
import { yesMatchesRequest } from "./yes-rules.ts";

type DrawStudioCapabilities = Extract<
  ImageStudioPort["capabilities"],
  { readonly kind: "draw" }
>;

type PictureProgramStudioSettings = {
  readonly picturesFolder: string;
  readonly credentials: CredentialsPort;
  readonly program: string;
  readonly credential: string;
  readonly limits?: StudioLimits;
  readonly now?: () => number;
};

function refused(cause: string, repair: string): DrawImageResult {
  return { kind: "refused", cause, repair };
}

function validateRequestAndYes(
  request: ImageRequest,
  yes: ImageYes,
):
  | {
      readonly ok: true;
      readonly record: RequestRecord;
      readonly yesBytes: Uint8Array;
    }
  | { readonly ok: false; readonly refusal: DrawImageResult } {
  if (request.references.length > referenceLimit)
    return {
      ok: false,
      refusal: refused(
        `The request has ${String(request.references.length)} reference pictures, over the limit of ${String(referenceLimit)}.`,
        `Pass at most ${String(referenceLimit)} reference pictures.`,
      ),
    };
  for (const reference of request.references) {
    if (reference.bytes.length > referenceByteLimit)
      return {
        ok: false,
        refusal: refused(
          "A reference picture is larger than the 10 MiB limit.",
          "Use reference pictures smaller than 10 MiB.",
        ),
      };
    if (sha256Of(reference.bytes) !== reference.sha256)
      return {
        ok: false,
        refusal: refused(
          "A reference picture does not match its SHA-256 digest.",
          "Check the reference picture bytes and digest, then try again.",
        ),
      };
  }
  const record = requestRecordFrom(request);
  const parsedRecord = parseRequestRecord(requestRecordJson(record));
  if (parsedRecord === undefined)
    return {
      ok: false,
      refusal: refused(
        "The image request has invalid fields.",
        "Check caption, prompt, size, quality and references, then try again.",
      ),
    };
  const yesBytes = new TextEncoder().encode(yes.planText);
  if (!yesMatchesRequest(yesBytes, yes.sha256, parsedRecord))
    return {
      ok: false,
      refusal: refused(
        "The yes does not match this image request.",
        "Run meme make plan again and give the new yes.",
      ),
    };
  return { ok: true, record: parsedRecord, yesBytes };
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
  private readonly now: () => number;
  private readonly activeRuns = new Set<string>();

  constructor(settings: PictureProgramStudioSettings) {
    this.picturesFolder = settings.picturesFolder;
    this.credentials = settings.credentials;
    this.program = settings.program;
    this.credential = settings.credential;
    this.limits = settings.limits ?? studioLimits;
    this.now = settings.now ?? Date.now;
  }

  look(run: RunKey): Promise<DrawImageLook> {
    if (this.activeRuns.has(run.text))
      return Promise.resolve({ kind: "drawing" });
    return Promise.resolve(inspectRunFolder(this.picturesFolder, run));
  }

  async draw(
    request: ImageRequest,
    yes: ImageYes,
    signal: AbortSignal,
  ): Promise<DrawImageResult> {
    const limitsCheck = checkStudioLimits(this.limits);
    if (!limitsCheck.ok) return refused(limitsCheck.cause, limitsCheck.repair);
    const checked = validateRequestAndYes(request, yes);
    if (!checked.ok) return checked.refusal;
    if (this.activeRuns.has(request.run.text)) return { kind: "drawing" };
    const requestBytes = jsonRecordBytes(requestRecordJson(checked.record));
    const requestSha256 = sha256Of(requestBytes);
    const existing = this.existingAnswer(request.run, requestSha256);
    if (existing !== null) return existing;
    if (signal.aborted) return { kind: "not-sent" };
    const goodUntilMilliseconds =
      Math.trunc(this.now()) +
      Math.min(this.limits.studioMilliseconds, nextGoodForLimit);
    const staged = this.stageOrRefuse({
      request,
      requestBytes,
      requestSha256,
      yesBytes: checked.yesBytes,
      yesSha256: yes.sha256,
      goodUntilMilliseconds,
    });
    if (staged !== null) return staged;
    const outcome = await this.invokeProgram(request.run, signal);
    return this.finishDraw(
      request.run,
      requestSha256,
      goodUntilMilliseconds,
      outcome,
      signal,
    );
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
      !otherRequestInRun(runFolder, requestSha256)
    )
      return inspectRunFolder(this.picturesFolder, run);
    return refused(
      `Run ${run.text} was already used for a different request.`,
      "Start a new Run with a new Run key.",
    );
  }

  private stageOrRefuse(input: {
    readonly request: ImageRequest;
    readonly requestBytes: Uint8Array;
    readonly requestSha256: string;
    readonly yesBytes: Uint8Array;
    readonly yesSha256: string;
    readonly goodUntilMilliseconds: number;
  }): DrawImageResult | null {
    try {
      return this.stageRunFiles(input);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      const runFolder = join(this.picturesFolder, input.request.run.text);
      return refused(
        `The request for Run ${input.request.run.text} could not be saved, so nothing was sent. ${error.message}`,
        `Check that ${runFolder} can be written and the disk has space, then run the same command again.`,
      );
    }
  }

  private stageRunFiles(input: {
    readonly request: ImageRequest;
    readonly requestBytes: Uint8Array;
    readonly requestSha256: string;
    readonly yesBytes: Uint8Array;
    readonly yesSha256: string;
    readonly goodUntilMilliseconds: number;
  }): DrawImageResult | null {
    if (!makeRunFolder(this.picturesFolder))
      return refused(
        `The pictures folder ${this.picturesFolder} is not a private folder.`,
        `Make ${this.picturesFolder} a real 0700 folder, then try again.`,
      );
    const runFolder = join(this.picturesFolder, input.request.run.text);
    if (!makeRunFolder(runFolder))
      return refused(
        `The Run folder ${runFolder} is not a private folder.`,
        `Make ${runFolder} a real 0700 folder, then try again.`,
      );
    for (let index = 0; index < input.request.references.length; index += 1) {
      const reference = input.request.references[index];
      if (reference !== undefined)
        writeRunBytes(runFolder, `given-${String(index + 1)}`, reference.bytes);
    }
    writeRunBytes(runFolder, "request.json", input.requestBytes);
    writeRunBytes(runFolder, "yes.json", input.yesBytes);
    writeRunBytes(
      this.picturesFolder,
      "next.json",
      jsonRecordBytes(
        nextRecordJson({
          version: 2,
          run: input.request.run,
          requestSha256: input.requestSha256,
          yesSha256: input.yesSha256,
          deadlineMilliseconds: this.limits.programMilliseconds,
          goodUntilMilliseconds: input.goodUntilMilliseconds,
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
    requestSha256: string,
    goodUntilMilliseconds: number,
    outcome: ProgramRunResult,
    signal: AbortSignal,
  ): DrawImageResult {
    const looked = inspectRunFolder(this.picturesFolder, run, requestSha256);
    if (looked.kind !== "not-sent") return looked;
    if (outcome.kind === "missing")
      return refused(
        `Credential ${outcome.credential} is missing.`,
        `Store the ${outcome.credential} Credential, then run the same command again.`,
      );
    if (outcome.kind === "refused")
      return refused(outcome.cause, outcome.repair);
    if (signal.aborted) return { kind: "not-sent" };
    const notSent = readNotSentRefusal(
      this.picturesFolder,
      run,
      requestSha256,
      goodUntilMilliseconds,
    );
    if (notSent !== null) return notSent;
    return refused(
      `The picture program stopped before sending Run ${run.text}.`,
      "Check the inputs and Credentials setup, then run the same command again.",
    );
  }
}
