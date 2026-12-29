import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RunKey } from "../../src/artifact/rules.ts";
import type { ImageRequest, ImageSize } from "../../src/concept/rules.ts";
import { PictureProgramStudio } from "../../src/image-studio/image-studio.ts";
import { fieldOf } from "../../src/pack/rules.ts";
import type { ImageResult } from "../../src/shared/ports.ts";
import { FakeCredentials } from "./fakes/credentials.ts";
import { yesForRequest } from "./picture-program-setup.ts";

export const pictureProgramCommandProcessPath = import.meta.path;

export type CommandProcessConfig = {
  readonly action: "draw" | "look";
  readonly picturesFolder: string;
  readonly planFolder: string;
  readonly home: string;
  readonly testEntryPath: string;
  readonly credentialKey: string;
  readonly run: string;
  readonly caption: string;
  readonly prompt: string;
  readonly size: ImageSize;
  readonly programMilliseconds: number;
  readonly studioMilliseconds: number;
  readonly ruleLimitMilliseconds: number;
  readonly resultFile: string;
  readonly readyFile?: string | undefined;
  readonly sentWhenAnsweredFile?: string | undefined;
};

function stringField(raw: unknown, key: string): string {
  const value = fieldOf(raw, key);
  if (typeof value !== "string") throw new Error(`Missing ${key}`);
  return value;
}

function numberField(raw: unknown, key: string): number {
  const value = fieldOf(raw, key);
  if (typeof value !== "number") throw new Error(`Missing ${key}`);
  return value;
}

function parseConfig(path: string): CommandProcessConfig {
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
  const action = stringField(raw, "action");
  if (action !== "draw" && action !== "look")
    throw new Error(`Bad action ${action}`);
  const size = stringField(raw, "size");
  if (size !== "1024x1024" && size !== "1024x1536" && size !== "1536x1024")
    throw new Error(`Bad size ${size}`);
  const readyFile = fieldOf(raw, "readyFile");
  const sentWhenAnsweredFile = fieldOf(raw, "sentWhenAnsweredFile");
  return {
    action,
    picturesFolder: stringField(raw, "picturesFolder"),
    planFolder: stringField(raw, "planFolder"),
    home: stringField(raw, "home"),
    testEntryPath: stringField(raw, "testEntryPath"),
    credentialKey: stringField(raw, "credentialKey"),
    run: stringField(raw, "run"),
    caption: stringField(raw, "caption"),
    prompt: stringField(raw, "prompt"),
    size,
    programMilliseconds: numberField(raw, "programMilliseconds"),
    studioMilliseconds: numberField(raw, "studioMilliseconds"),
    ruleLimitMilliseconds: numberField(raw, "ruleLimitMilliseconds"),
    resultFile: stringField(raw, "resultFile"),
    ...(typeof readyFile === "string" ? { readyFile } : {}),
    ...(typeof sentWhenAnsweredFile === "string"
      ? { sentWhenAnsweredFile }
      : {}),
  };
}

function serializeResult(result: ImageResult): unknown {
  if (result.kind === "done")
    return {
      ...result,
      image: result.image.byteLength,
    };
  return result;
}

async function runWorker(configPath: string): Promise<void> {
  const config = parseConfig(configPath);
  const parsedRun = RunKey.parse(config.run);
  if (!parsedRun.ok) throw new Error(parsedRun.cause);
  const request: ImageRequest = {
    run: parsedRun.value,
    caption: config.caption,
    prompt: config.prompt,
    size: config.size,
    quality: "medium",
    references: [],
  };
  const credentials = new FakeCredentials(
    new Map([["openai-api-key", config.credentialKey]]),
    {
      programs: new Map([
        [
          "picture-program",
          {
            command: [
              process.execPath,
              config.testEntryPath,
              config.planFolder,
            ],
            workingFolder: config.picturesFolder,
            home: config.home,
            envKey: "OPENAI_API_KEY",
            limitMilliseconds: config.ruleLimitMilliseconds,
            graceMilliseconds: 200,
          },
        ],
      ]),
    },
  );
  const studio = new PictureProgramStudio({
    picturesFolder: config.picturesFolder,
    credentials,
    program: "picture-program",
    credential: "openai-api-key",
    limits: {
      programMilliseconds: config.programMilliseconds,
      studioMilliseconds: config.studioMilliseconds,
    },
  });
  if (config.readyFile !== undefined)
    writeFileSync(config.readyFile, `${String(process.pid)}\n`);
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.on("SIGTERM", stop);
  try {
    const answer: ImageResult =
      config.action === "look"
        ? await studio.look(parsedRun.value)
        : await studio.draw(request, yesForRequest(request), controller.signal);
    const sentWhenAnswered = existsSync(
      join(config.picturesFolder, config.run, "sent"),
    );
    if (config.sentWhenAnsweredFile !== undefined)
      writeFileSync(config.sentWhenAnsweredFile, String(sentWhenAnswered));
    const unfinishedFile = `${config.resultFile}.tmp`;
    writeFileSync(
      unfinishedFile,
      `${JSON.stringify(serializeResult(answer))}\n`,
    );
    renameSync(unfinishedFile, config.resultFile);
  } finally {
    process.off("SIGTERM", stop);
  }
}

if (import.meta.main) {
  const configPath = process.argv[2];
  if (configPath === undefined) process.exitCode = 2;
  else await runWorker(configPath);
}
