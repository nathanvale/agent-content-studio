import { describe, expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ArtifactKey, RunKey } from "../src/artifact/rules.ts";
import { Catalogue } from "../src/catalogue/catalogue.ts";
import { parseRun } from "../src/catalogue/run-record.ts";
import {
  addReaction,
  makeApprovedMeme,
  planRemove,
  scanTreeForMarkers,
  snapshotTree,
} from "./support/meme-remove.ts";
import { planMeme, setTestSpendingCap } from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

describe("meme remove promises 1 to 5", () => {
  test("promise 1: without a yes, or with a yes for another scope, nothing changes byte for byte", async () => {
    const privateFolder = testFolder("remove-p1-priv-");
    const studio = skeleton({
      privateFolder,
      initialNow: Date.UTC(2026, 11, 15, 12, 0, 0),
    });
    try {
      const { run } = await makeApprovedMeme(studio);
      const before = snapshotTree(studio.stateRoot);

      const plan = await planRemove(studio, run);
      expect(snapshotTree(studio.stateRoot)).toEqual(before);

      const oneTryPlan = await planRemove(studio, run, true);
      expect(oneTryPlan.fingerprint).not.toBe(plan.fingerprint);
      expect(snapshotTree(studio.stateRoot)).toEqual(before);

      const wrongScope = await studio.run([
        "meme",
        "remove",
        run,
        "--yes",
        oneTryPlan.fingerprint,
      ]);
      expect(wrongScope.causeCode).toBe("DOMAIN_YES_MISMATCH");
      expect(snapshotTree(studio.stateRoot)).toEqual(before);

      const badDigest = await studio.run([
        "meme",
        "remove",
        run,
        "--yes",
        "0".repeat(64),
      ]);
      expect(badDigest.causeCode).toBe("DOMAIN_YES_MISMATCH");
      expect(snapshotTree(studio.stateRoot)).toEqual(before);
    } finally {
      rmSync(studio.home, { recursive: true, force: true });
      rmSync(privateFolder, { recursive: true, force: true });
    }
  });

  test("promises 2 and 3: whole-meme removal leaves no planted markers anywhere and shrinks Run record to exact Section D fields", async () => {
    const privateFolder = testFolder("remove-p2-priv-");
    const studio = skeleton({
      privateFolder,
      initialNow: Date.UTC(2026, 11, 15, 12, 0, 0),
      timeZone: "UTC",
    });
    try {
      const uniqueCaption = "PlantedCaptionMarker9182";
      const uniqueScene = "PlantedSceneMarker7364 with tiny lantern";
      const uniqueWords = "PlantedReactionWords5544";
      const { run } = await makeApprovedMeme(studio, {
        concept: {
          caption: uniqueCaption,
          scene: uniqueScene,
          size: "1024x1536",
          why: "PlantedWhyMarker3322",
        },
        askedBy: "sam",
      });
      await addReaction(studio, run, [
        "--from",
        "recipient",
        "--as",
        "loved",
        "--words",
        uniqueWords,
      ]);
      await addReaction(studio, run, ["--running-gag", "on"]);

      const cat = new Catalogue(join(studio.stateRoot, "catalogue"));
      const parsedRun = RunKey.parse(run);
      if (!parsedRun.ok) throw new Error(parsedRun.cause);
      const beforeRun = cat.run(parsedRun.value);
      expect(beforeRun.kind).toBe("found");
      if (beforeRun.kind !== "found" || beforeRun.value.kind !== "active")
        throw new Error("Expected active run");
      const requestHash = beforeRun.value.requestSha256;
      const beforeArt = cat.artifact(ArtifactKey.forRun(parsedRun.value));
      if (beforeArt.kind !== "found" || beforeArt.value.kind !== "meme-image")
        throw new Error("Expected meme artifact");
      const pictureHash = beforeArt.value.imageSha256;
      const driveId = beforeArt.value.kept?.place ?? "";
      expect(driveId.length).toBeGreaterThan(0);

      const planned = await planRemove(studio, run);
      const done = await studio.run(planned.yes);
      expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");

      expect(done.message).toContain(
        "Drive deletes the bin for good after 30 days",
      );
      expect(done.message).toContain("2027-01-14");
      expect(done.message).toContain("OpenAI's own copy");
      expect(done.message).toContain("messages already sent");
      expect(done.message).toContain("Time Machine");
      expect(done.message).toContain("Git history of the private folder");
      expect(done.message).toContain(
        "Reactions in a private folder this tool used before",
      );
      expect(done.message.toLowerCase()).not.toContain("erased");
      expect(done.message.toLowerCase()).not.toContain("everywhere");
      expect(done.message.toLowerCase()).not.toContain("nothing is left");

      const hits = scanTreeForMarkers(
        [studio.stateRoot, privateFolder],
        [
          uniqueCaption,
          uniqueScene,
          uniqueWords,
          "PlantedWhyMarker3322",
          driveId,
          pictureHash,
          requestHash,
        ],
      );
      expect(hits).toEqual([]);

      const rawRun: unknown = JSON.parse(
        readFileSync(
          join(studio.stateRoot, "catalogue", "runs", `${run}.json`),
          "utf8",
        ),
      );
      const rawObj =
        typeof rawRun === "object" && rawRun !== null ? rawRun : {};
      expect(Object.keys(rawObj).toSorted()).toEqual([
        "askedBy",
        "deleted",
        "run",
        "spending",
      ]);
      const rawSpending: unknown = Reflect.get(rawObj, "spending");
      const rawSpendingObj =
        typeof rawSpending === "object" && rawSpending !== null
          ? rawSpending
          : {};
      expect(Object.keys(rawSpendingObj).toSorted()).toEqual([
        "cost",
        "day",
        "ending",
        "month",
        "order",
      ]);
      expect(Reflect.get(Object(rawRun), "deleted")).toBe(true);
      expect(Reflect.get(Object(rawRun), "askedBy")).toBe("sam");
      expect(Reflect.get(Object(rawSpending), "causeCode")).toBeUndefined();

      expect(
        parseRun({
          run,
          deleted: true,
          askedBy: "sam",
          requestSha256: requestHash,
        }),
      ).toBeUndefined();
      expect(
        parseRun({
          run,
          deleted: true,
          askedBy: "sam",
          spending: {
            order: 1,
            day: "2026-12-15",
            month: "2026-12",
            cost: 64_000,
            ending: "done",
            causeCode: "err",
          },
        }),
      ).toBeUndefined();

      const repeat = await studio.run(planned.yes);
      expect(repeat.causeCode, repeat.message).toBe("SUCCESS_UNCHANGED");
      expect(repeat.message).toContain("already removed");

      const stateRep = await studio.run(["state", "report"]);
      expect(stateRep.causeCode).toBe("SUCCESS_UNCHANGED");
      expect(Reflect.get(Object(stateRep.data), "unreadable")).toEqual([]);

      const keepChk = await studio.run(["keep", "check"]);
      expect(keepChk.causeCode).toBe("SUCCESS_UNCHANGED");
    } finally {
      rmSync(studio.home, { recursive: true, force: true });
      rmSync(privateFolder, { recursive: true, force: true });
    }
  });

  test("promises 4 and 5: spending totals, labels, day count, and 3-failure stop stay intact after removal, and spending reset plan copes", async () => {
    const studio = skeleton({
      initialNow: Date.UTC(2026, 11, 15, 12, 0, 0),
      timeZone: "UTC",
    });
    try {
      await setTestSpendingCap(studio.stateRoot, "10.00");

      const pDone = await planMeme(studio);
      expect(
        (await studio.run([...pDone.yes, "--asked-by", "sam"])).causeCode,
      ).toBe("SUCCESS_COMPLETED");

      studio.fakes.imageStudio.answer = {
        kind: "blocked",
        stage: "input",
        categories: ["test"],
      };
      const pBlocked = await planMeme(studio);
      expect(
        (await studio.run([...pBlocked.yes, "--asked-by", "alex"])).causeCode,
      ).toBe("DOMAIN_IMAGE_NOT_DRAWN");

      studio.fakes.imageStudio.answer = {
        kind: "failed",
        causeCode: "server-error",
        message: "server broke",
        sent: true,
        paid: "yes",
        usage: { usCents: 6, costFrom: "usage" },
      };
      const failedRuns: string[] = [];
      for (let i = 0; i < 3; i += 1) {
        const pf = await planMeme(studio);
        expect(
          (await studio.run([...pf.yes, "--asked-by", "me"])).causeCode,
        ).toBe("DOMAIN_IMAGE_NOT_DRAWN");
        failedRuns.push(pf.run);
      }

      const monthBefore = await studio.run(["spending", "show"]);
      expect(monthBefore.causeCode).toBe("SUCCESS_UNCHANGED");

      const blockedNext = await planMeme(studio);
      expect((await studio.run(blockedNext.yes)).causeCode).toBe(
        "DOMAIN_SPENDING_REFUSED",
      );

      for (const run of [pDone.run, pBlocked.run, ...failedRuns]) {
        const rp = await planRemove(studio, run);
        expect((await studio.run(rp.yes)).causeCode).toBe("SUCCESS_COMPLETED");
      }

      const monthAfter = await studio.run(["spending", "show"]);
      expect(monthAfter.causeCode).toBe("SUCCESS_UNCHANGED");
      expect(Reflect.get(Object(monthAfter.data), "totalUsCents")).toBe(
        Reflect.get(Object(monthBefore.data), "totalUsCents"),
      );
      expect(Reflect.get(Object(monthAfter.data), "byLabel")).toEqual(
        Reflect.get(Object(monthBefore.data), "byLabel"),
      );
      expect(Reflect.get(Object(monthAfter.data), "dayCount")).toBe(
        Reflect.get(Object(monthBefore.data), "dayCount"),
      );

      const stillStopped = await studio.run(blockedNext.yes);
      expect(stillStopped.causeCode).toBe("DOMAIN_SPENDING_REFUSED");

      const resetPlan = await studio.run(["spending", "reset", "plan"]);
      expect(resetPlan.causeCode, resetPlan.message).toBe("SUCCESS_UNCHANGED");
      expect(resetPlan.message).toContain("removed");
    } finally {
      rmSync(studio.home, { recursive: true, force: true });
    }
  });

  test("promise 4 open reservation: removing a not-sent try with open reservation gives money back", async () => {
    const studio = skeleton({
      initialNow: Date.UTC(2026, 11, 15, 12, 0, 0),
      timeZone: "UTC",
    });
    try {
      await setTestSpendingCap(studio.stateRoot, "5.00");
      const cat = new Catalogue(join(studio.stateRoot, "catalogue"));
      const key = RunKey.parse("run-open-unsent");
      if (!key.ok) throw new Error(key.cause);
      await cat.createRun({
        kind: "active",
        run: key.value,
        requestSha256: "a".repeat(64),
        askedBy: "me",
        imageStudio: { kind: "studio", studio: "fake-image-studio" },
        spending: {
          order: 1,
          day: "2026-12-15",
          month: "2026-12",
          reserveCost: 70_000,
          settleCost: null,
          ending: null,
          causeCode: null,
        },
      });
      const before = await studio.run(["spending", "show"]);
      expect(Reflect.get(Object(before.data), "totalUsCents")).toBe(7);

      const rp = await planRemove(studio, "run-open-unsent");
      expect((await studio.run(rp.yes)).causeCode).toBe("SUCCESS_COMPLETED");

      const after = await studio.run(["spending", "show"]);
      expect(Reflect.get(Object(after.data), "totalUsCents")).toBe(0);
    } finally {
      rmSync(studio.home, { recursive: true, force: true });
    }
  });
});
