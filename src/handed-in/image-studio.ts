import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { RunKey } from "../artifact/rules.ts";
import type { ImageRequest } from "../concept/rules.ts";
import type {
  HandedInImageLook,
  HandedInImageResult,
  HandedInStudioCapabilities,
  ImageStudioPort,
} from "../shared/ports.ts";
import type { readBytes } from "../shared/read-bytes.ts";
import { parsePictureBytes, pictureByteLimit } from "./picture-bytes.ts";

export function handedInPathFor(folder: string, run: RunKey): string {
  return join(folder, `${run.text}.png`);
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

export class HandedInImageStudio implements ImageStudioPort {
  readonly capabilities: HandedInStudioCapabilities;
  private readonly readFile: typeof readBytes;

  constructor(folder: string, readFile: typeof readBytes) {
    this.capabilities = { kind: "hand-in", folder };
    this.readFile = readFile;
  }

  look(run: RunKey): Promise<HandedInImageLook> {
    return Promise.resolve(this.inspect(run));
  }

  draw(
    request: ImageRequest,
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
    if (inspected.kind === "waiting")
      mkdirSync(this.capabilities.folder, { recursive: true });
    return Promise.resolve(inspected);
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
