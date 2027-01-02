import { existsSync } from "node:fs";
import { join } from "node:path";
import type { RunKey } from "../artifact/rules.ts";
import type { ImageRequest } from "../concept/rules.ts";
import { sha256Of } from "../keep/rules.ts";
import type {
  CredentialsPort,
  DrawProblem,
  ImageRemoveAnswer,
  ImageStudioHeld,
  ImageStudioPort,
  ImageYes,
  ProgramRunResult,
  ProgramStart,
} from "../shared/ports.ts";
import {
  checkStudioLimits,
  nextGoodForLimit,
  nextRecordJson,
  requestRecordJson,
  studioCostUsCents,
  studioLimits,
  type StudioLimits,
} from "./rules.ts";
import {
  checkRunFolder,
  entryExists,
  jsonRecordBytes,
  makeRunFolder,
  removeRunBytes,
  writeRunBytes,
} from "./run-folder.ts";
import {
  lookRunFolder,
  otherRequestInRun,
  readNotSentRefusal,
  readRunFolderState,
  type DrawImageLook,
  type DrawImageResult,
} from "./run-look.ts";
import { removeRunFolder } from "./run-remove.ts";
import { answerOtherCommand, startDraw } from "./draw-checks.ts";
import {
  commandLockPath,
  lockRefusalFor,
  lockUnknownMessageFor,
  nextEntryName,
  programLockPath,
  studioLock,
  type StudioLock,
} from "./studio-lock.ts";
import { parseRequestAndYes } from "./yes-rules.ts";

export type ProgramRunner = Partial<CredentialsPort> &
  Pick<CredentialsPort, "runProgram">;

const nextJsonByteLimit = 1024 * 1024;
type DrawStudioCapabilities = Extract<
  ImageStudioPort["capabilities"],
  { readonly kind: "draw" }
>;

type StagedRunInput = {
  readonly request: ImageRequest;
  readonly requestBytes: Uint8Array;
  readonly requestSha256: string;
  readonly yesBytes: Uint8Array;
  readonly yesSha256: string;
  readonly goodUntilMilliseconds: number;
};

type PictureProgramStudioSettings = {
  readonly picturesFolder: string;
  readonly credentials: ProgramRunner;
  readonly program: string;
  readonly credential: string;
  readonly limits?: StudioLimits;
  readonly now?: () => number;
  readonly locks?: StudioLock;
  readonly drawProblem?: DrawProblem | null;
};

function refused(cause: string, repair: string): DrawImageResult {
  return { kind: "refused", cause, repair };
}

function inDoubt(
  causeCode: string,
  message: string,
  sent: boolean | "unknown",
): DrawImageLook {
  return { kind: "in-doubt", causeCode, message, sent, paid: "unknown" };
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
  readonly drawProblem: DrawProblem | null;
  private readonly picturesFolder: string;
  private readonly credentials: ProgramRunner;
  private readonly program: string;
  private readonly credential: string;
  private readonly limits: StudioLimits;
  private readonly now: () => number;
  private readonly locks: StudioLock;

  constructor(settings: PictureProgramStudioSettings) {
    this.picturesFolder = settings.picturesFolder;
    this.credentials = settings.credentials;
    this.program = settings.program;
    this.credential = settings.credential;
    this.limits = settings.limits ?? studioLimits;
    this.now = settings.now ?? Date.now;
    this.locks = settings.locks ?? studioLock;
    this.drawProblem = settings.drawProblem ?? null;
  }

  look(run: RunKey): Promise<DrawImageLook> {
    return Promise.resolve(this.lookNow(run));
  }

  remove(run: RunKey): Promise<ImageRemoveAnswer> {
    return Promise.resolve(
      removeRunFolder(this.picturesFolder, run, this.locks),
    );
  }

  hasRunFolder(run: RunKey): Promise<boolean> {
    return Promise.resolve(
      checkRunFolder(join(this.picturesFolder, run.text)) !== "missing",
    );
  }

  busy(): Promise<ImageStudioHeld> {
    const commandCheck = this.locks.checkCommand(this.picturesFolder);
    if (commandCheck.status === "held")
      return Promise.resolve({
        busy: true,
        cause: "Another image Studio command holds the command lock",
      });
    const programCheck = this.locks.checkProgram(this.picturesFolder);
    if (programCheck.status === "held")
      return Promise.resolve({
        busy: true,
        cause: "Another picture is currently being drawn in the image Studio",
      });
    return Promise.resolve({ busy: false });
  }

  private lookNow(run: RunKey): DrawImageLook {
    return lookRunFolder(this.picturesFolder, run, this.locks, this.now());
  }

  async draw(
    request: ImageRequest,
    yes: ImageYes,
    signal: AbortSignal,
    start?: ProgramStart,
  ): Promise<DrawImageResult> {
    const limitsCheck = checkStudioLimits(this.limits);
    if (!limitsCheck.ok) return refused(limitsCheck.cause, limitsCheck.repair);
    const checked = parseRequestAndYes(request, yes);
    if (!checked.ok) return checked.refusal;
    const requestBytes = jsonRecordBytes(requestRecordJson(checked.record));
    const requestSha256 = sha256Of(requestBytes);
    if (signal.aborted) return this.lookNow(request.run);
    if (!makeRunFolder(this.picturesFolder))
      return refused(
        `The pictures folder ${this.picturesFolder} is not a private folder.`,
        `Make ${this.picturesFolder} a real 0700 folder, then try again.`,
      );
    const locked = this.locks.takeCommand(this.picturesFolder);
    if (locked.status === "held")
      return answerOtherCommand(this.picturesFolder, request.run, () =>
        this.existingAnswer(request.run, requestSha256),
      );
    if (locked.status === "unusable" || locked.status === "unsupported")
      return lockRefusalFor(
        commandLockPath(this.picturesFolder),
        this.picturesFolder,
        locked,
      );
    const { lock: commandLock } = locked;
    try {
      return await this.drawUnderCommandLock({
        request,
        requestBytes,
        requestSha256,
        yesBytes: checked.yesBytes,
        yesSha256: yes.sha256,
        signal,
        start,
        commandLock,
      });
    } finally {
      commandLock.release();
    }
  }

  private takeBackNext(bytes: Uint8Array): ReturnType<typeof removeRunBytes> {
    const folder = this.picturesFolder;
    return removeRunBytes(folder, nextEntryName, bytes, nextJsonByteLimit);
  }

  private async drawUnderCommandLock(input: {
    readonly request: ImageRequest;
    readonly requestBytes: Uint8Array;
    readonly requestSha256: string;
    readonly yesBytes: Uint8Array;
    readonly yesSha256: string;
    readonly signal: AbortSignal;
    readonly start: ProgramStart | undefined;
    readonly commandLock: { readonly stillHeld: () => boolean };
  }): Promise<DrawImageResult> {
    const {
      request,
      requestBytes,
      requestSha256,
      yesBytes,
      yesSha256,
      signal,
      start,
      commandLock,
    } = input;
    const existing = this.existingAnswer(request.run, requestSha256);
    if (existing !== null) return existing;
    const blocked =
      startDraw(this.picturesFolder, request.run, this.locks) ??
      this.existingAnswer(request.run, requestSha256);
    if (blocked !== null) return blocked;
    const goodUntilMilliseconds =
      Math.trunc(this.now()) +
      Math.min(this.limits.studioMilliseconds, nextGoodForLimit);
    const staged = this.stageOrRefuse({
      request,
      requestBytes,
      requestSha256,
      yesBytes,
      yesSha256,
      goodUntilMilliseconds,
    });
    if (!staged.ok) return staged.refusal;
    if (!commandLock.stillHeld()) {
      this.takeBackNext(staged.nextBytes);
      return refused(
        `The command lock ${commandLockPath(this.picturesFolder)} was lost before starting the picture program, so this command sent nothing.`,
        `Check that nothing is modifying ${this.picturesFolder}, then run the same command again.`,
      );
    }
    const outcome = await this.invokeProgram(signal, start);
    return this.finishDraw({
      run: request.run,
      requestSha256,
      goodUntilMilliseconds,
      nextBytes: staged.nextBytes,
      outcome,
      signal,
    });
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
      !otherRequestInRun(runFolder, run, requestSha256)
    )
      return this.lookNow(run);
    return refused(
      `Run ${run.text} was already used for a different request.`,
      "Start a new Run with a new Run key.",
    );
  }

  private stageOrRefuse(
    input: StagedRunInput,
  ):
    | { readonly ok: true; readonly nextBytes: Uint8Array }
    | { readonly ok: false; readonly refusal: DrawImageResult } {
    try {
      return this.stageRunFiles(input);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      const runFolder = join(this.picturesFolder, input.request.run.text);
      return {
        ok: false,
        refusal: refused(
          `The request for Run ${input.request.run.text} could not be saved, so nothing was sent. ${error.message}`,
          `Check that ${runFolder} can be written and the disk has space, then run the same command again.`,
        ),
      };
    }
  }

  private stageRunFiles(
    input: StagedRunInput,
  ):
    | { readonly ok: true; readonly nextBytes: Uint8Array }
    | { readonly ok: false; readonly refusal: DrawImageResult } {
    const runFolder = join(this.picturesFolder, input.request.run.text);
    if (!makeRunFolder(runFolder))
      return {
        ok: false,
        refusal: refused(
          `The Run folder ${runFolder} is not a private folder.`,
          `Make ${runFolder} a real 0700 folder, then try again.`,
        ),
      };
    for (let index = 0; index < input.request.references.length; index += 1) {
      const reference = input.request.references[index];
      if (reference !== undefined)
        writeRunBytes(runFolder, `given-${String(index + 1)}`, reference.bytes);
    }
    writeRunBytes(runFolder, "request.json", input.requestBytes);
    writeRunBytes(runFolder, "yes.json", input.yesBytes);
    const nextBytes = jsonRecordBytes(
      nextRecordJson({
        version: 2,
        run: input.request.run,
        requestSha256: input.requestSha256,
        yesSha256: input.yesSha256,
        deadlineMilliseconds: this.limits.programMilliseconds,
        goodUntilMilliseconds: input.goodUntilMilliseconds,
      }),
    );
    writeRunBytes(this.picturesFolder, nextEntryName, nextBytes);
    return { ok: true, nextBytes };
  }

  private async invokeProgram(
    signal: AbortSignal,
    start: ProgramStart | undefined,
  ): Promise<ProgramRunResult> {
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
        ...(start === undefined ? {} : { start }),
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
    }
  }

  private finishDraw(input: {
    readonly run: RunKey;
    readonly requestSha256: string;
    readonly goodUntilMilliseconds: number;
    readonly nextBytes: Uint8Array;
    readonly outcome: ProgramRunResult;
    readonly signal: AbortSignal;
  }): DrawImageResult {
    const {
      run,
      requestSha256,
      goodUntilMilliseconds,
      nextBytes,
      outcome,
      signal,
    } = input;
    const nextRemoved = this.takeBackNext(nextBytes);
    const programLock = this.locks.checkProgram(this.picturesFolder);
    const snapshot = readRunFolderState(
      this.picturesFolder,
      run,
      requestSha256,
    );
    if (snapshot.kind === "result") return snapshot.answer;
    if (snapshot.kind === "unusable-folder")
      return inDoubt(
        "folder-unusable",
        snapshot.message,
        snapshot.hasSent ? true : "unknown",
      );
    const runFolder = join(this.picturesFolder, run.text);
    if (!existsSync(runFolder))
      return inDoubt(
        "folder-unusable",
        `The Run folder ${runFolder} was gone when the picture program ended, so this cannot tell whether the request was sent. Look for that folder and put it back.`,
        "unknown",
      );
    const hasSent = snapshot.kind === "sent-only";
    const unfinished = this.finishUnfinished(
      run,
      hasSent,
      nextRemoved,
      programLock,
    );
    if (unfinished !== null) return unfinished;
    return this.finishUnsent(
      run,
      requestSha256,
      goodUntilMilliseconds,
      outcome,
      signal,
    );
  }

  private finishUnfinished(
    run: RunKey,
    hasSent: boolean,
    nextRemoved: ReturnType<typeof removeRunBytes>,
    programLock: ReturnType<StudioLock["checkProgram"]>,
  ): DrawImageLook | null {
    const sentState: boolean | "unknown" = hasSent ? true : "unknown";
    if (programLock.status === "held") return { kind: "drawing" };
    if (
      programLock.status === "unusable" ||
      programLock.status === "unsupported"
    )
      return inDoubt(
        "lock-unusable",
        lockUnknownMessageFor(
          programLockPath(this.picturesFolder),
          this.picturesFolder,
          programLock,
        ),
        sentState,
      );
    if (hasSent)
      return inDoubt(
        "no-result",
        `Run ${run.text} was sent, but no result was written in ${join(this.picturesFolder, run.text)}.`,
        true,
      );
    if (nextRemoved === "failed")
      return inDoubt(
        "request-not-removed",
        `The staged request file ${join(this.picturesFolder, nextEntryName)} could not be removed after the picture program ended.`,
        "unknown",
      );
    return null;
  }

  private finishUnsent(
    run: RunKey,
    requestSha256: string,
    goodUntilMilliseconds: number,
    outcome: ProgramRunResult,
    signal: AbortSignal,
  ): DrawImageResult {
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
