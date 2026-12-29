import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkFileLock } from "agent-cli-kernel/file-lock";
import type { ImageRequest } from "../src/concept/rules.ts";
import type { PictureProgramStudio } from "../src/image-studio/image-studio.ts";
import {
  createLockSetup,
  killPidQuietly,
  lockRequestFor,
  okResponseStep,
  pidAlive,
  waitLockNotHeld,
  waitUntil,
  type SpawnedCommand,
} from "./support/picture-program-lock-setup.ts";
import { readRecordedRequests } from "./support/picture-program-plan.ts";

type TrackedCommand = {
  readonly run: string;
  readonly cmd: SpawnedCommand;
  done: boolean;
};

function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function readResultKind(resultFile: string): string | null {
  if (!existsSync(resultFile)) return null;
  const parsed: unknown = JSON.parse(readFileSync(resultFile, "utf8"));
  if (typeof parsed !== "object" || parsed === null) return null;
  const kind: unknown = Reflect.get(parsed, "kind");
  return typeof kind === "string" ? kind : null;
}

function readLiveDrawingRun(picturesFolder: string): string | null {
  if (checkFileLock(join(picturesFolder, "program.lock")).status !== "held")
    return null;
  const drawingPath = join(picturesFolder, "drawing.json");
  if (!existsSync(drawingPath)) return null;
  try {
    const parsed: unknown = JSON.parse(readFileSync(drawingPath, "utf8"));
    const runField: unknown = Reflect.get(Object(parsed), "run");
    return typeof runField === "string" ? runField : null;
  } catch {
    return null;
  }
}

function assertRequestCounts(
  planFolder: string,
  seed: number,
  stepLabel: string,
): void {
  const recorded = readRecordedRequests(planFolder);
  const countsByRun = new Map<string, number>();
  const openPids = new Set<number>();
  for (const req of recorded) {
    if (req.run !== undefined)
      countsByRun.set(req.run, (countsByRun.get(req.run) ?? 0) + 1);
    if (req.pid !== undefined && pidAlive(req.pid)) openPids.add(req.pid);
  }
  for (const [runName, count] of countsByRun) {
    if (count > 1)
      throw new Error(
        `Seed ${String(seed)} step ${stepLabel}: Run ${runName} sent ${String(count)} requests`,
      );
  }
  if (openPids.size > 1)
    throw new Error(
      `Seed ${String(seed)} step ${stepLabel}: ${String(openPids.size)} requests open at once`,
    );
}

function assertCommandResults(
  activeCommands: readonly TrackedCommand[],
  checkedResults: Set<string>,
  seed: number,
  stepLabel: string,
): void {
  for (const entry of activeCommands) {
    if (checkedResults.has(entry.cmd.resultFile)) continue;
    const kind = readResultKind(entry.cmd.resultFile);
    if (kind === null) continue;
    checkedResults.add(entry.cmd.resultFile);
    const hasSent =
      readFileSync(`${entry.cmd.resultFile}.sent`, "utf8") === "true";
    if (hasSent && (kind === "not-sent" || kind === "refused"))
      throw new Error(
        `Seed ${String(seed)} step ${stepLabel}: Run ${entry.run} has sent but command answered ${kind}`,
      );
  }
}

async function assertLookInvariants(
  picturesFolder: string,
  studio: PictureProgramStudio,
  runs: readonly ImageRequest[],
  seed: number,
  stepLabel: string,
): Promise<void> {
  const liveDrawingRun = readLiveDrawingRun(picturesFolder);
  for (const req of runs) {
    const looked = await studio.look(req.run);
    const hasSent = existsSync(join(picturesFolder, req.run.text, "sent"));
    if (hasSent && looked.kind === "not-sent")
      throw new Error(
        `Seed ${String(seed)} step ${stepLabel}: Run ${req.run.text} has sent but look answered not-sent`,
      );
    if (
      liveDrawingRun === req.run.text &&
      checkFileLock(join(picturesFolder, "program.lock")).status === "held" &&
      looked.kind === "in-doubt"
    )
      throw new Error(
        `Seed ${String(seed)} step ${stepLabel}: live drawing Run ${req.run.text} called in-doubt`,
      );
  }
}

async function waitPidsDead(
  pids: Iterable<number>,
  limitMilliseconds: number,
): Promise<void> {
  for (const pid of pids) {
    if (pidAlive(pid))
      await waitUntil(
        () => !pidAlive(pid),
        `program ${String(pid)}`,
        limitMilliseconds,
      );
  }
}

const seedFromEnv = Number(process.env.ACS_LOCK_SEED);
const testSeed =
  Number.isSafeInteger(seedFromEnv) && seedFromEnv > 0 ? seedFromEnv : 20261229;

describe("generated real-process lock invariants", () => {
  test(`3 Runs with random starts, kills, and looks preserve all invariants (seed ${String(testSeed)})`, async () => {
    const h = createLockSetup("acs-one-gen-");
    const rng = makeRng(testSeed);
    const runs: readonly ImageRequest[] = [
      lockRequestFor("run-gen-1", "Gen one"),
      lockRequestFor("run-gen-2", "Gen two"),
      lockRequestFor("run-gen-3", "Gen three"),
    ];
    const activeCommands: TrackedCommand[] = [];
    const activeProgramPids = new Set<number>();
    const checkedResults = new Set<string>();
    const studio = h.makeStudio({
      programMilliseconds: 3000,
      studioMilliseconds: 3800,
    });
    const reachedFile = join(h.planFolder, "reached");
    const holdUntilFile = join(h.planFolder, "release");
    const beforeSentReachedFile = join(h.planFolder, "before-sent-reached");
    const beforeSentHoldUntilFile = join(h.planFolder, "before-sent-release");
    const programPidFile = join(h.planFolder, "program.pid");

    const resetHold = (holdBeforeSent: boolean) => {
      rmSync(reachedFile, { force: true });
      rmSync(holdUntilFile, { force: true });
      rmSync(beforeSentReachedFile, { force: true });
      rmSync(beforeSentHoldUntilFile, { force: true });
      h.setPlan({
        steps: [okResponseStep({ reachedFile, holdUntilFile })],
        programPidFile,
        ...(holdBeforeSent
          ? { beforeSentReachedFile, beforeSentHoldUntilFile }
          : {}),
      });
    };

    const releaseAllHolds = () => {
      writeFileSync(beforeSentHoldUntilFile, "go\n");
      writeFileSync(holdUntilFile, "go\n");
    };

    const checkAll = async (stepLabel: string) => {
      assertRequestCounts(h.planFolder, testSeed, stepLabel);
      assertCommandResults(activeCommands, checkedResults, testSeed, stepLabel);
      await assertLookInvariants(
        h.picturesFolder,
        studio,
        runs,
        testSeed,
        stepLabel,
      );
    };

    const startCommandStep = async (pick: ImageRequest, step: number) => {
      const holdBeforeSent = rng() < 0.4;
      const anyRunning = activeCommands.some((entry) => !entry.done);
      if (!anyRunning) resetHold(holdBeforeSent);
      const cmd = h.spawnCommand({ request: pick });
      const tracked: TrackedCommand = { run: pick.run.text, cmd, done: false };
      void cmd.exited.then(() => {
        tracked.done = true;
      });
      activeCommands.push(tracked);
      if (!anyRunning) {
        const target = holdBeforeSent ? beforeSentReachedFile : reachedFile;
        await waitUntil(
          () => existsSync(target) || tracked.done,
          `step ${String(step)} start`,
          3000,
        );
        if (existsSync(programPidFile))
          activeProgramPids.add(h.readPidFile(programPidFile));
        return;
      }
      await waitUntil(
        () => tracked.done || existsSync(reachedFile),
        `step ${String(step)} concurrent`,
        2000,
      );
    };

    const killCommandStep = async () => {
      const liveCmd = activeCommands.find((entry) => !entry.done);
      if (liveCmd === undefined) return;
      liveCmd.cmd.kill("SIGKILL");
      await liveCmd.cmd.exited;
      await waitLockNotHeld(join(h.picturesFolder, "command.lock"));
    };

    const killProgramStep = async () => {
      const livePid = [...activeProgramPids].find((pid) => pidAlive(pid));
      if (livePid === undefined) return;
      killPidQuietly(livePid, "SIGKILL");
      await waitUntil(
        () => !pidAlive(livePid),
        `killed ${String(livePid)}`,
        3000,
      );
      await waitLockNotHeld(join(h.picturesFolder, "program.lock"));
    };

    const drainStep = async () => {
      releaseAllHolds();
      for (const entry of activeCommands)
        if (!entry.done) await entry.cmd.exited;
      await waitPidsDead(activeProgramPids, 4000);
    };

    try {
      for (let step = 0; step < 12; step += 1) {
        const pick = runs[Math.floor(rng() * runs.length)] ?? runs[0];
        if (pick === undefined) continue;
        const roll = rng();
        if (roll < 0.35) await startCommandStep(pick, step);
        else if (roll < 0.55) await killCommandStep();
        else if (roll < 0.75) await killProgramStep();
        else await drainStep();
        await checkAll(`#${String(step)}`);
      }
      await drainStep();
      await waitLockNotHeld(join(h.picturesFolder, "command.lock"));
      await waitLockNotHeld(join(h.picturesFolder, "program.lock"));
      await checkAll("final");
      for (const req of runs)
        expect((await studio.look(req.run)).kind).not.toBe("drawing");
    } finally {
      await h.cleanup();
    }
  }, 40_000);
});
