import { lstatSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { RunKey } from "../artifact/rules.ts";
import type { ImageRequest } from "../concept/rules.ts";
import type {
  HandedInImageLook,
  HandedInImageResult,
  HandedInStudioCapabilities,
  ImageRemoveAnswer,
  ImageStudioHeld,
  ImageStudioPort,
  ImageYes,
} from "../shared/ports.ts";
import type { readBytes } from "../shared/read-bytes.ts";
import {
  parsePictureBytes,
  pictureByteLimit,
} from "../shared/picture-bytes.ts";

export function handedInPathFor(folder: string, run: RunKey): string {
  return join(folder, `${run.text}.png`);
}

export function handedInPictureAt(folder: string, run: RunKey): string | null {
  const path = handedInPathFor(folder, run);
  try {
    lstatSync(path);
    return path;
  } catch (error) {
    const code = fileSystemErrorCode(error);
    return code === "ENOENT" || code === "ENOTDIR" ? null : path;
  }
}

function otherFilesIn(folder: string): readonly string[] {
  try {
    return readdirSync(folder).filter((name) => !name.startsWith("."));
  } catch (error) {
    const code: unknown = Reflect.get(Object(error), "code");
    if (
      code === "ENOENT" ||
      code === "ENOTDIR" ||
      code === "EACCES" ||
      code === "EPERM"
    )
      return [];
    throw error;
  }
}

const systemErrorCode = /^E[A-Z0-9]+$/;

function fileSystemErrorCode(error: unknown): string | undefined {
  const code: unknown = Reflect.get(Object(error), "code");
  return typeof code === "string" &&
    code !== "EBADF" &&
    systemErrorCode.test(code)
    ? code
    : undefined;
}

function folderRepairFor(folder: string, code: string): string {
  if (code === "EEXIST" || code === "ENOTDIR")
    return `Remove or move the file blocking ${folder}, then run the same meme make command again.`;
  if (code === "EACCES" || code === "EPERM")
    return `Give your user write permission to create ${folder}, then run the same meme make command again.`;
  return `Fix the problem preventing ${folder} from being created (${code}), then run the same meme make command again.`;
}

export class HandedInImageStudio implements ImageStudioPort {
  readonly capabilities: HandedInStudioCapabilities;
  private readonly readFile: typeof readBytes;
  private readonly makeFolder: typeof mkdirSync;

  constructor(
    folder: string,
    readFile: typeof readBytes,
    makeFolder: typeof mkdirSync = mkdirSync,
  ) {
    this.capabilities = { kind: "hand-in", folder };
    this.readFile = readFile;
    this.makeFolder = makeFolder;
  }

  look(run: RunKey): Promise<HandedInImageLook> {
    return Promise.resolve(this.inspect(run));
  }

  hasRunFolder(_run: RunKey): Promise<boolean> {
    return Promise.resolve(false);
  }

  busy(): Promise<ImageStudioHeld> {
    return Promise.resolve({ busy: false });
  }

  remove(run: RunKey): Promise<ImageRemoveAnswer> {
    const path = handedInPictureAt(this.capabilities.folder, run);
    return Promise.resolve(
      path === null ? { kind: "missing" } : { kind: "left", path },
    );
  }

  draw(
    request: ImageRequest,
    _yes: ImageYes,
    signal: AbortSignal,
  ): Promise<HandedInImageResult> {
    const expectedPath = handedInPathFor(this.capabilities.folder, request.run);
    if (signal.aborted)
      return Promise.resolve({
        kind: "waiting",
        message: `Stopped before reading the handed-in picture for Run ${request.run.text} at ${expectedPath}`,
        repair: `Save a PNG picture at ${expectedPath}, then run the same meme make command again.`,
      });
    const inspected = this.inspect(request.run);
    if (inspected.kind === "waiting") {
      const folderProblem = this.ensureFolder();
      if (folderProblem !== null) return Promise.resolve(folderProblem);
    }
    return Promise.resolve(inspected);
  }

  private ensureFolder(): HandedInImageLook | null {
    const { folder } = this.capabilities;
    try {
      this.makeFolder(folder, { recursive: true });
      return null;
    } catch (error) {
      const code = fileSystemErrorCode(error);
      if (code === undefined) throw error;
      return {
        kind: "waiting",
        message: `The hand-in folder ${folder} could not be created (${code})`,
        repair: folderRepairFor(folder, code),
      };
    }
  }

  private inspect(run: RunKey): HandedInImageLook {
    const { folder } = this.capabilities;
    const fileName = `${run.text}.png`;
    const expectedPath = handedInPathFor(folder, run);
    const saveRepair = `Save a PNG picture at ${expectedPath}, then run the same meme make command again.`;
    const read = this.readFile(folder, fileName, pictureByteLimit);
    switch (read.kind) {
      case "read": {
        const cleaned = parsePictureBytes(read.bytes);
        return cleaned.ok
          ? { kind: "done", form: "handed-in", image: cleaned.value }
          : {
              kind: "waiting",
              message: `${cleaned.cause} at ${expectedPath}`,
              repair: cleaned.repair,
            };
      }
      case "missing": {
        const others = otherFilesIn(folder);
        const message =
          others.length > 0
            ? `No handed-in picture for Run ${run.text} at ${expectedPath}. Other files in ${folder} were not used, because this Run reads only ${fileName}`
            : `Waiting for the handed-in picture for Run ${run.text} at ${expectedPath}`;
        return { kind: "waiting", message, repair: saveRepair };
      }
      case "refused":
        return {
          kind: "waiting",
          message: `The file at ${expectedPath} cannot be used: ${read.message}`,
          repair: `Save a regular PNG file (not a symbolic link) of at most 20 MiB at ${expectedPath}, then run the same meme make command again.`,
        };
      case "locked":
        return {
          kind: "waiting",
          message: `The file at ${expectedPath} cannot be read (${read.code})`,
          repair: `Give your user read permission on ${expectedPath}, then run the same meme make command again.`,
        };
      case "unopened":
        return {
          kind: "waiting",
          message: `The file at ${expectedPath} cannot be opened (${read.code})`,
          repair: saveRepair,
        };
      default: {
        const unhandled: never = read;
        return unhandled;
      }
    }
  }
}
