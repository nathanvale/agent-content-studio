import { describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkFileLock, takeFileLock } from "agent-cli-kernel/file-lock";
import { buildPictureProgram } from "../scripts/build-picture-program.ts";
import { PictureProgramStudio } from "../src/image-studio/image-studio.ts";
import {
  nextRecordJson,
  requestRecordFrom,
  requestRecordJson,
} from "../src/image-studio/rules.ts";
import {
  jsonRecordBytes,
  writeRunBytes,
} from "../src/image-studio/run-folder.ts";
import { sha256Of } from "../src/keep/rules.ts";
import {
  createLockSetup,
  killPidQuietly,
  lockRequestFor,
  okResponseStep,
  pidAlive,
  testEntryPath,
  waitLockNotHeld,
  waitUntil,
} from "./support/picture-program-lock-setup.ts";
import { readRecordedRequests } from "./support/picture-program-plan.ts";
import { never, yesForRequest } from "./support/picture-program-setup.ts";

describe("one picture at a time across real processes", () => {
  test("two commands for two Runs at the same moment draw one, refuse the other, then draw the second afterwards", async () => {
    const h = createLockSetup("acs-one-p1-");
    try {
      const reachedFile = join(h.planFolder, "reached");
      const holdUntilFile = join(h.planFolder, "release");
      h.setPlan({
        steps: [
          okResponseStep({ reachedFile, holdUntilFile }),
          okResponseStep(),
        ],
      });
      const firstReq = lockRequestFor("run-p1-first", "First caption");
      const secondReq = lockRequestFor("run-p1-second", "Second caption");
      const cmdA = h.spawnCommand({ request: firstReq });
      await waitUntil(() => existsSync(reachedFile), "the marker file", 4000);
      const cmdB = h.spawnCommand({ request: secondReq });
      await cmdB.exited;
      const resultB = cmdB.readResult();
      expect(resultB).toMatchObject({ kind: "refused" });
      expect(JSON.stringify(resultB)).toMatch(/another picture command/i);
      expect(JSON.stringify(resultB)).toMatch(/wait/i);
      expect(readRecordedRequests(h.planFolder)).toHaveLength(1);
      writeFileSync(holdUntilFile, "go\n");
      await cmdA.exited;
      expect(cmdA.readResult()).toMatchObject({ kind: "done", form: "drawn" });
      const cmdBAgain = h.spawnCommand({ request: secondReq });
      await cmdBAgain.exited;
      expect(cmdBAgain.readResult()).toMatchObject({
        kind: "done",
        form: "drawn",
      });
      expect(readRecordedRequests(h.planFolder)).toHaveLength(2);

      const thirdReq = lockRequestFor("run-p1-third", "Third caption");
      const heldCmdLock = takeFileLock(join(h.picturesFolder, "command.lock"));
      if (heldCmdLock.status !== "taken")
        throw new Error(
          `Expected command.lock taken, got ${heldCmdLock.status}`,
        );
      try {
        const cmdWhileLockHeld = h.spawnCommand({ request: thirdReq });
        await cmdWhileLockHeld.exited;
        expect(cmdWhileLockHeld.readResult()).toMatchObject({
          kind: "refused",
        });
        expect(readRecordedRequests(h.planFolder)).toHaveLength(2);
      } finally {
        heldCmdLock.lock.release();
      }
    } finally {
      await h.cleanup();
    }
  });

  test("two commands for one Run send one request and the other says drawing or the finished answer", async () => {
    const h = createLockSetup("acs-one-p2-");
    try {
      const reachedFile = join(h.planFolder, "reached");
      const holdUntilFile = join(h.planFolder, "release");
      h.setPlan({
        steps: [
          okResponseStep({ reachedFile, holdUntilFile }),
          okResponseStep(),
        ],
      });
      const req = lockRequestFor("run-p2-same", "Same run");
      const cmdA = h.spawnCommand({ request: req });
      await waitUntil(() => existsSync(reachedFile), "the marker file", 4000);
      const cmdB = h.spawnCommand({ request: req });
      await cmdB.exited;
      expect(cmdB.readResult()).toEqual({ kind: "drawing" });
      writeFileSync(holdUntilFile, "go\n");
      await cmdA.exited;
      expect(cmdA.readResult()).toMatchObject({ kind: "done", form: "drawn" });
      const cmdC = h.spawnCommand({ request: req });
      await cmdC.exited;
      expect(cmdC.readResult()).toMatchObject({ kind: "done", form: "drawn" });
      let programStartedAgain = false;
      const noRunStudio = new PictureProgramStudio({
        picturesFolder: h.picturesFolder,
        credentials: {
          lease: (credential) =>
            Promise.resolve({ kind: "missing", credential }),
          runProgram: () => {
            programStartedAgain = true;
            return Promise.resolve({ kind: "ended" as const });
          },
        },
        program: "picture-program",
        credential: "openai-api-key",
      });
      const fromLockRead = await noRunStudio.draw(
        req,
        yesForRequest(req),
        never,
      );
      expect(fromLockRead).toMatchObject({ kind: "done", form: "drawn" });
      expect(programStartedAgain).toBe(false);
      expect(readRecordedRequests(h.planFolder)).toHaveLength(1);
    } finally {
      await h.cleanup();
    }
  });

  test("killing the command while its program draws keeps look saying drawing, refuses another Run, then returns the picture with no second request", async () => {
    const h = createLockSetup("acs-one-p3-");
    try {
      const reachedFile = join(h.planFolder, "reached");
      const holdUntilFile = join(h.planFolder, "release");
      const programPidFile = join(h.planFolder, "program.pid");
      h.setPlan({
        steps: [
          okResponseStep({ reachedFile, holdUntilFile }),
          okResponseStep(),
        ],
        programPidFile,
      });
      const firstReq = lockRequestFor("run-p3-first", "Survives command kill");
      const secondReq = lockRequestFor("run-p3-second", "Other run");
      const cmdA = h.spawnCommand({ request: firstReq });
      await waitUntil(() => existsSync(reachedFile), "the marker file", 4000);
      const programPid = h.readPidFile(programPidFile);
      cmdA.kill("SIGKILL");
      await cmdA.exited;
      await waitLockNotHeld(join(h.picturesFolder, "command.lock"));
      expect(pidAlive(programPid)).toBe(true);
      const studio = h.makeStudio();
      expect(await studio.look(firstReq.run)).toEqual({ kind: "drawing" });
      const refusedOther = await studio.draw(
        secondReq,
        yesForRequest(secondReq),
        never,
      );
      expect(refusedOther).toMatchObject({ kind: "refused" });
      expect(JSON.stringify(refusedOther)).toMatch(/another picture command/i);
      expect(readRecordedRequests(h.planFolder)).toHaveLength(1);
      writeFileSync(holdUntilFile, "go\n");
      await waitUntil(() => !pidAlive(programPid), "program to finish");
      await waitLockNotHeld(join(h.picturesFolder, "program.lock"));
      const again = await studio.draw(firstReq, yesForRequest(firstReq), never);
      expect(again).toMatchObject({ kind: "done", form: "drawn" });
      expect(readRecordedRequests(h.planFolder)).toHaveLength(1);
    } finally {
      await h.cleanup();
    }
  });

  test("killing the program after sent moves look to in-doubt once the lock is free and sends nothing again", async () => {
    const h = createLockSetup("acs-one-p4-");
    try {
      const reachedFile = join(h.planFolder, "reached");
      const holdUntilFile = join(h.planFolder, "release");
      const programPidFile = join(h.planFolder, "program.pid");
      h.setPlan({
        steps: [
          okResponseStep({ reachedFile, holdUntilFile }),
          okResponseStep(),
        ],
        programPidFile,
      });
      const req = lockRequestFor("run-p4-kill-after-sent", "After sent");
      const cmd = h.spawnCommand({ request: req });
      await waitUntil(() => existsSync(reachedFile), "the marker file", 4000);
      const programPid = h.readPidFile(programPidFile);
      const studio = h.makeStudio();
      expect(await studio.look(req.run)).toEqual({ kind: "drawing" });
      killPidQuietly(programPid, "SIGKILL");
      await waitUntil(
        () => !pidAlive(programPid),
        "program to die after SIGKILL",
      );
      await waitLockNotHeld(join(h.picturesFolder, "program.lock"));
      await cmd.exited;
      expect(existsSync(join(h.picturesFolder, "drawing.json"))).toBe(true);
      const looked = await studio.look(req.run);
      expect(looked).toMatchObject({
        kind: "in-doubt",
        causeCode: "no-result",
        sent: true,
        paid: "unknown",
      });
      const again = await studio.draw(req, yesForRequest(req), never);
      expect(again).toEqual(looked);
      expect(readRecordedRequests(h.planFolder)).toHaveLength(1);
    } finally {
      await h.cleanup();
    }
  });

  test("killing the program before sent yields not-sent and the same command then draws it once", async () => {
    const h = createLockSetup("acs-one-p5-");
    try {
      const beforeSentReachedFile = join(h.planFolder, "before-sent-reached");
      const beforeSentHoldUntilFile = join(h.planFolder, "before-sent-release");
      const programPidFile = join(h.planFolder, "program.pid");
      h.setPlan({
        steps: [okResponseStep()],
        beforeSentReachedFile,
        beforeSentHoldUntilFile,
        programPidFile,
      });
      const req = lockRequestFor("run-p5-kill-before-sent", "Before sent");
      const cmd = h.spawnCommand({ request: req });
      await waitUntil(
        () => existsSync(beforeSentReachedFile),
        "the marker file",
        4000,
      );
      const programPid = h.readPidFile(programPidFile);
      expect(existsSync(join(h.picturesFolder, req.run.text, "sent"))).toBe(
        false,
      );
      expect(existsSync(join(h.picturesFolder, "drawing.json"))).toBe(true);
      killPidQuietly(programPid, "SIGKILL");
      await waitUntil(
        () => !pidAlive(programPid),
        "program to die before sent",
      );
      await waitLockNotHeld(join(h.picturesFolder, "program.lock"));
      await cmd.exited;
      const studio = h.makeStudio();
      expect(await studio.look(req.run)).toEqual({ kind: "not-sent" });
      expect(readRecordedRequests(h.planFolder)).toHaveLength(0);
      h.setPlan({ steps: [okResponseStep()] });
      const drawn = await studio.draw(req, yesForRequest(req), never);
      expect(drawn).toMatchObject({ kind: "done", form: "drawn" });
      expect(readRecordedRequests(h.planFolder)).toHaveLength(1);
    } finally {
      await h.cleanup();
    }
  });

  test("a compiled test entry holds program.lock and SIGKILL frees it", async () => {
    const h = createLockSetup("acs-one-p14-");
    try {
      const compiledBin = join(h.root, "picture-program-test-bin");
      const built = buildPictureProgram({
        root: h.root,
        entryPath: testEntryPath,
        outputPath: compiledBin,
      });
      if (!built.ok) throw new Error(built.cause);

      const reachedFile = join(h.planFolder, "reached");
      const holdUntilFile = join(h.planFolder, "release");
      h.setPlan({
        steps: [okResponseStep({ reachedFile, holdUntilFile })],
      });
      const req = lockRequestFor("run-p14-compiled", "Compiled binary lock");
      const runFolder = join(h.picturesFolder, req.run.text);
      mkdirSync(runFolder, { mode: 0o700, recursive: true });
      const reqBytes = jsonRecordBytes(
        requestRecordJson(requestRecordFrom(req)),
      );
      const yes = yesForRequest(req);
      writeRunBytes(runFolder, "request.json", reqBytes);
      writeRunBytes(
        runFolder,
        "yes.json",
        new TextEncoder().encode(yes.planText),
      );
      writeRunBytes(
        h.picturesFolder,
        "next.json",
        jsonRecordBytes(
          nextRecordJson({
            version: 2,
            run: req.run,
            requestSha256: sha256Of(reqBytes),
            yesSha256: yes.sha256,
            deadlineMilliseconds: 4000,
            goodUntilMilliseconds: Date.now() + 60_000,
          }),
        ),
      );

      const child = spawn(compiledBin, [h.planFolder], {
        cwd: h.picturesFolder,
        env: h.minimalEnv,
        stdio: "ignore",
      });
      const pid = child.pid ?? 0;
      h.trackPid(pid);
      const exited = new Promise<void>((resolveExit) => {
        child.once("exit", () => resolveExit());
      });
      await waitUntil(() => existsSync(reachedFile), "the marker file", 4000);
      const lockPath = join(h.picturesFolder, "program.lock");
      expect(checkFileLock(lockPath)).toEqual({ status: "held" });
      expect(takeFileLock(lockPath)).toEqual({ status: "held" });
      killPidQuietly(pid, "SIGKILL");
      await exited;
      await waitLockNotHeld(lockPath);
      expect(checkFileLock(lockPath)).toEqual({ status: "free" });
      const retaken = takeFileLock(lockPath);
      expect(retaken.status).toBe("taken");
      if (retaken.status === "taken") retaken.lock.release();
    } finally {
      await h.cleanup();
    }
  });
});
