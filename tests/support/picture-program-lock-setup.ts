import { spawn, type ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { checkFileLock } from "agent-cli-kernel/file-lock";
import { RunKey } from "../../src/artifact/rules.ts";
import type { ImageRequest } from "../../src/concept/rules.ts";
import { PictureProgramStudio } from "../../src/image-studio/image-studio.ts";
import type { StudioLimits } from "../../src/image-studio/rules.ts";
import { FakeCredentials } from "./fakes/credentials.ts";
import { createPictureBytes } from "./picture-bytes.ts";
import {
  pictureProgramCommandProcessPath,
  type CommandProcessConfig,
} from "./picture-program-command-process.ts";
import {
  minimalSystemPath,
  writeNetworkPlan,
  type FakeNetworkPlan,
  type FakeNetworkStep,
} from "./picture-program-plan.ts";
import { madeUpKey } from "./picture-program-setup.ts";
import { testFolder } from "./test-folder.ts";

export const testEntryPath = resolve(
  import.meta.dir,
  "./picture-program-test-entry.ts",
);

export const lockTestPng = createPictureBytes({
  width: 4,
  height: 4,
  colorType: 6,
  bitDepth: 8,
  interlace: 0,
});

export function okResponseStep(hold?: {
  readonly reachedFile?: string;
  readonly holdUntilFile?: string;
}): FakeNetworkStep {
  return {
    kind: "response",
    status: 200,
    requestId: "req_lock_0001",
    bodyText: JSON.stringify({
      created: 1735286400,
      model: "gpt-image-2.6-sunburst",
      data: [{ b64_json: Buffer.from(lockTestPng).toString("base64") }],
      usage: {
        input_tokens: 100,
        input_tokens_details: { image_tokens: 0, text_tokens: 100 },
        output_tokens: 2000,
        total_tokens: 2100,
      },
    }),
    ...(hold ?? {}),
  };
}

export function lockRunKeyFor(label: string): RunKey {
  const parsed = RunKey.parse(label);
  if (!parsed.ok) throw new Error(parsed.cause);
  return parsed.value;
}

export function lockRequestFor(
  label: string,
  caption = "Low tide",
): ImageRequest {
  return {
    run: lockRunKeyFor(label),
    caption,
    prompt: "A made-up crab holds a tiny umbrella.",
    size: "1024x1024",
    quality: "medium",
    references: [],
  };
}

export function waitUntil(
  check: () => boolean,
  what: string,
  limitMilliseconds = 8000,
): Promise<void> {
  if (check()) return Promise.resolve();
  return new Promise<void>((resolveWait, rejectWait) => {
    const deadline = Date.now() + limitMilliseconds;
    const timer = setInterval(() => {
      if (check()) {
        clearInterval(timer);
        resolveWait();
        return;
      }
      if (Date.now() >= deadline) {
        clearInterval(timer);
        rejectWait(
          new Error(
            `Timed out after ${String(limitMilliseconds)} ms waiting for ${what}.`,
          ),
        );
      }
    }, 10);
  });
}

export async function waitLockNotHeld(
  lockPath: string,
  limitMilliseconds = 5000,
): Promise<void> {
  await waitUntil(
    () => checkFileLock(lockPath).status !== "held",
    `${lockPath} to clear`,
    limitMilliseconds,
  );
}

export function killPidQuietly(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal);
  } catch (error) {
    const code: unknown = Reflect.get(Object(error), "code");
    if (code === "ESRCH") return;
    throw error;
  }
}

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function lockStudioFor(
  folders: {
    readonly picturesFolder: string;
    readonly planFolder: string;
    readonly home: string;
  },
  limits: StudioLimits = {
    programMilliseconds: 4000,
    studioMilliseconds: 4800,
  },
): PictureProgramStudio {
  const { picturesFolder, planFolder, home } = folders;
  return new PictureProgramStudio({
    picturesFolder,
    credentials: new FakeCredentials(new Map([["openai-api-key", madeUpKey]]), {
      programs: new Map([
        [
          "picture-program",
          {
            command: [process.execPath, testEntryPath, planFolder],
            workingFolder: picturesFolder,
            home,
            envKey: "OPENAI_API_KEY",
            limitMilliseconds: limits.studioMilliseconds + 1000,
            graceMilliseconds: 200,
          },
        ],
      ]),
    }),
    program: "picture-program",
    credential: "openai-api-key",
    limits,
  });
}

export type SpawnedCommand = {
  readonly pid: number;
  readonly resultFile: string;
  readonly exited: Promise<number | null>;
  readonly readResult: () => unknown;
  readonly kill: (signal: NodeJS.Signals) => void;
};

export function createLockSetup(prefix = "acs-one-") {
  const root = testFolder(prefix);
  const picturesFolder = join(root, "pictures");
  const planFolder = join(root, "plan");
  const home = join(root, "home");
  mkdirSync(picturesFolder, { mode: 0o700, recursive: true });
  mkdirSync(home, { mode: 0o700, recursive: true });
  mkdirSync(planFolder, { mode: 0o700, recursive: true });
  const children: ChildProcess[] = [];
  const extraPids = new Set<number>();
  let workerCount = 0;

  const setPlan = (plan: Omit<FakeNetworkPlan, "expectedKey">) =>
    writeNetworkPlan(planFolder, { expectedKey: madeUpKey, ...plan });

  const makeStudio = (limits?: StudioLimits) =>
    lockStudioFor({ picturesFolder, planFolder, home }, limits);

  const spawnCommand = (input: {
    readonly action?: "draw" | "look";
    readonly request: ImageRequest;
    readonly readyFile?: string;
    readonly programMilliseconds?: number;
    readonly studioMilliseconds?: number;
    readonly ruleLimitMilliseconds?: number;
  }): SpawnedCommand => {
    workerCount += 1;
    const configPath = join(root, `worker-${String(workerCount)}.json`);
    const resultFile = join(root, `worker-${String(workerCount)}-result.json`);
    const config: CommandProcessConfig = {
      action: input.action ?? "draw",
      picturesFolder,
      planFolder,
      home,
      testEntryPath,
      credentialKey: madeUpKey,
      run: input.request.run.text,
      caption: input.request.caption,
      prompt: input.request.prompt,
      size: input.request.size,
      programMilliseconds: input.programMilliseconds ?? 4000,
      studioMilliseconds: input.studioMilliseconds ?? 4800,
      ruleLimitMilliseconds: input.ruleLimitMilliseconds ?? 5500,
      resultFile,
      sentWhenAnsweredFile: `${resultFile}.sent`,
      ...(input.readyFile === undefined ? {} : { readyFile: input.readyFile }),
    };
    writeFileSync(configPath, `${JSON.stringify(config)}\n`);
    const child = spawn(
      process.execPath,
      [pictureProgramCommandProcessPath, configPath],
      {
        cwd: root,
        env: {
          ...process.env,
          HOME: home,
          TMPDIR: root,
          STATE_TEST_DIR: root,
        },
        stdio: "ignore",
      },
    );
    children.push(child);
    const pid = child.pid ?? 0;
    const exited = new Promise<number | null>((resolveExit) => {
      child.once("exit", (code) => resolveExit(code));
      child.once("error", () => resolveExit(null));
    });
    return {
      pid,
      resultFile,
      exited,
      readResult: (): unknown => JSON.parse(readFileSync(resultFile, "utf8")),
      kill: (signal) => {
        if (pid > 0) killPidQuietly(pid, signal);
      },
    };
  };

  const trackPid = (pid: number) => {
    if (pid > 0) extraPids.add(pid);
  };

  const readPidFile = (filePath: string): number => {
    const pid = Number(readFileSync(filePath, "utf8").trim());
    trackPid(pid);
    return pid;
  };

  const cleanup = async () => {
    for (const pid of extraPids) killPidQuietly(pid, "SIGKILL");
    for (const child of children)
      if (child.pid !== undefined && child.exitCode === null)
        killPidQuietly(child.pid, "SIGKILL");
    await Promise.all(
      children.map(
        (child) =>
          new Promise<void>((resolveDone) => {
            if (child.exitCode !== null || child.signalCode !== null) {
              resolveDone();
              return;
            }
            child.once("exit", () => resolveDone());
            child.once("error", () => resolveDone());
          }),
      ),
    );
    for (const pid of extraPids) {
      if (pidAlive(pid)) {
        try {
          await waitUntil(
            () => !pidAlive(pid),
            `pid ${String(pid)} to exit`,
            1000,
          );
        } catch {
          killPidQuietly(pid, "SIGKILL");
        }
      }
    }
    if (existsSync(root)) rmSync(root, { recursive: true, force: true });
  };

  return {
    root,
    picturesFolder,
    planFolder,
    home,
    minimalEnv: {
      HOME: home,
      LANG: "C",
      PATH: minimalSystemPath,
      OPENAI_API_KEY: madeUpKey,
    },
    setPlan,
    makeStudio,
    spawnCommand,
    trackPid,
    readPidFile,
    cleanup,
  };
}
