import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ActiveRunRecord } from "../src/catalogue/run-record.ts";
import { Catalogue } from "../src/catalogue/catalogue.ts";
import { madeUpConcept, planMeme, setTestSpendingCap } from "./support/meme.ts";
import {
  createLockSetup,
  lockRunKeyFor,
  okResponseStep,
  waitUntil,
} from "./support/picture-program-lock-setup.ts";
import { readRecordedRequests } from "./support/picture-program-plan.ts";
import {
  baseNowMilliseconds,
  never,
  pictureProgramSetup,
  pictureRequestFor,
  yesForRequest,
} from "./support/picture-program-setup.ts";
import { memeMakeProcessPath } from "./support/meme-make-process.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

const longLimits = {
  programMilliseconds: 30_000,
  studioMilliseconds: 31_000,
};

describe("two yeses never send two requests", () => {
  test("the same yes given by another process while the first request is out is refused and sends nothing", async () => {
    const h = createLockSetup("two-yeses-");
    const reachedFile = join(h.planFolder, "reached");
    const holdUntilFile = join(h.planFolder, "release");
    const started: Promise<unknown>[] = [];
    try {
      h.setPlan({
        steps: [
          okResponseStep({ reachedFile, holdUntilFile }),
          okResponseStep(),
        ],
      });
      const studio = skeleton({
        stateFolder: join(h.root, "state"),
        imageStudioPort: () => h.makeStudio(longLimits),
      });
      await setTestSpendingCap(studio.stateRoot);
      const { yes } = await planMeme(studio, {
        ...madeUpConcept,
        size: "1024x1024",
      });

      const first = studio.run(yes);
      started.push(first);
      await waitUntil(() => existsSync(reachedFile), "the first request");
      const second = Bun.spawn(
        [
          process.execPath,
          memeMakeProcessPath,
          studio.stateRoot,
          h.picturesFolder,
          h.planFolder,
          h.home,
          ...yes,
        ],
        { cwd: h.root, stdin: "ignore", stdout: "pipe", stderr: "inherit" },
      );
      h.trackPid(second.pid);
      started.push(second.exited);
      const answer: unknown = JSON.parse(
        await new Response(second.stdout).text(),
      );
      const sentWhileHeld = readRecordedRequests(h.planFolder).length;
      writeFileSync(holdUntilFile, "go\n");
      const made = await first;

      expect(sentWhileHeld).toBe(1);
      expect(readRecordedRequests(h.planFolder)).toHaveLength(1);
      expect(answer).toEqual({
        causeCode: "DOMAIN_CHANGE_HELD",
        transactionState: "unchanged",
      });
      expect(made.causeCode, made.message).toBe("SUCCESS_COMPLETED");
    } finally {
      writeFileSync(holdUntilFile, "go\n");
      await Promise.allSettled(started);
      await h.cleanup();
    }
  }, 20_000);

  test.each([
    { change: "nothing changed", requests: 1 },
    { change: "another program wrote sent first", requests: 0 },
    { change: "sent cannot be written", requests: 0 },
  ])(
    "a program at its last step sends $requests when $change",
    async ({ change, requests }) => {
      const h = pictureProgramSetup();
      const request = pictureRequestFor("run-last-step");
      const runFolder = join(h.picturesFolder, request.run.text);
      const sentPath = join(runFolder, "sent");
      try {
        const sentBefore: boolean[] = [];
        h.useProgramNow(() => {
          sentBefore.push(existsSync(sentPath));
          if (sentBefore.length === 2) {
            if (change === "another program wrote sent first")
              writeFileSync(sentPath, "", { mode: 0o600 });
            if (change === "sent cannot be written")
              chmodSync(runFolder, 0o500);
          }
          return baseNowMilliseconds;
        });
        await h.studio.draw(request, yesForRequest(request), never);
        expect(sentBefore).toEqual([false, false]);
        expect(h.requests()).toBe(requests);
      } finally {
        if (existsSync(runFolder)) chmodSync(runFolder, 0o700);
        h.cleanup();
      }
    },
  );

  test("a second record for one Run is refused and leaves the first request in it", async () => {
    const root = testFolder("two-yeses-record-");
    const run = lockRunKeyFor("run-two-records");
    const recordFor = (requestSha256: string): ActiveRunRecord => ({
      kind: "active",
      run,
      requestSha256,
      askedBy: "sam-example",
      imageStudio: { kind: "studio", studio: "openai" },
    });
    const first = recordFor("a".repeat(64));
    expect(await new Catalogue(root).createRun(first)).toBe("created");
    expect(await new Catalogue(root).createRun(recordFor("b".repeat(64)))).toBe(
      "exists",
    );
    expect(new Catalogue(root).run(run)).toEqual({
      kind: "found",
      value: first,
    });
  });
});
