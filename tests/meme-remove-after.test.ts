import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { HandedInImageStudio } from "../src/handed-in/image-studio.ts";
import { readBytes } from "../src/shared/read-bytes.ts";
import {
  addReaction,
  makeApprovedMeme,
  planRemove,
} from "./support/meme-remove.ts";
import {
  madeUpConcept,
  planMeme,
  planPromoteMeme,
  setTestSpendingCap,
} from "./support/meme.ts";
import { createPictureBytes } from "./support/picture-bytes.ts";
import { makePreview, skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

describe("meme remove promises 12 to 14, 16, 17", () => {
  test("promise 12: removing only the first try leaves its second try and another meme byte for byte the same", async () => {
    const studio = skeleton({
      initialNow: Date.UTC(2026, 11, 15, 12, 0, 0),
    });
    try {
      await setTestSpendingCap(studio.stateRoot);
      const pMoon = await planMeme(studio);
      expect((await studio.run(pMoon.yes)).causeCode).toBe("SUCCESS_COMPLETED");
      const moonRun = pMoon.run;

      const pTry2 = await planMeme(studio, madeUpConcept, [
        "--try-again",
        moonRun,
      ]);
      expect((await studio.run(pTry2.yes)).causeCode).toBe("SUCCESS_COMPLETED");
      const try2Run = pTry2.run;

      const pOther = await planMeme(studio);
      expect((await studio.run(pOther.yes)).causeCode).toBe(
        "SUCCESS_COMPLETED",
      );
      const otherRun = pOther.run;

      const catRoot = join(studio.stateRoot, "catalogue");
      const try2Before = readFileSync(
        join(catRoot, "artifacts", `art-${try2Run}.json`),
      );
      const otherBefore = readFileSync(
        join(catRoot, "artifacts", `art-${otherRun}.json`),
      );

      const rp = await planRemove(studio, moonRun, true);
      expect((await studio.run(rp.yes)).causeCode).toBe("SUCCESS_COMPLETED");

      expect(
        readFileSync(join(catRoot, "artifacts", `art-${try2Run}.json`)),
      ).toEqual(try2Before);
      expect(
        readFileSync(join(catRoot, "artifacts", `art-${otherRun}.json`)),
      ).toEqual(otherBefore);
      expect(
        existsSync(join(catRoot, "artifacts", `art-${moonRun}.json`)),
      ).toBe(false);
    } finally {
      rmSync(studio.home, { recursive: true, force: true });
    }
  });

  test("promise 13: look says removed without asking studio, make and try-again refuse, surviving try never reuses removed number", async () => {
    const studio = skeleton({
      initialNow: Date.UTC(2026, 11, 15, 12, 0, 0),
    });
    try {
      await setTestSpendingCap(studio.stateRoot);
      const p1 = await planMeme(studio);
      expect((await studio.run(p1.yes)).causeCode).toBe("SUCCESS_COMPLETED");
      const p2 = await planMeme(studio, madeUpConcept, ["--try-again", p1.run]);
      expect((await studio.run(p2.yes)).causeCode).toBe("SUCCESS_COMPLETED");

      const rp2 = await planRemove(studio, p2.run, true);
      expect((await studio.run(rp2.yes)).causeCode).toBe("SUCCESS_COMPLETED");

      const callsBefore = studio.fakes.imageStudio.calls.length;
      const looked = await studio.run(["meme", "look", p2.run]);
      expect(looked.causeCode).toBe("SUCCESS_UNCHANGED");
      expect(Reflect.get(Object(looked.data), "state")).toBe("removed");
      expect(looked.message).not.toContain("not sent");
      expect(studio.fakes.imageStudio.calls.length).toBe(callsBefore);

      const lookSurviving = await studio.run(["meme", "look", p1.run]);
      expect(lookSurviving.causeCode).toBe("SUCCESS_UNCHANGED");
      const tries: unknown = Reflect.get(Object(lookSurviving.data), "tries");
      expect(tries).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ run: p2.run, saved: "removed" }),
        ]),
      );

      const sentBefore = studio.fakes.imageStudio.sent.length;
      const remakeRemoved = await studio.run(p2.yes);
      expect(remakeRemoved.causeCode).toBe("DOMAIN_RUN_USED");
      expect(remakeRemoved.message).toContain(`--try-again ${p1.run} to plan`);
      expect(remakeRemoved.message).not.toContain(`--try-again ${p2.run}`);
      expect(studio.fakes.imageStudio.sent.length).toBe(sentBefore);

      const tryFromRemoved = await studio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        p1.path,
        "--try-again",
        p2.run,
      ]);
      expect(tryFromRemoved.causeCode).toBe("DOMAIN_RUN_USED");

      const tryFromSurviving = await planMeme(studio, madeUpConcept, [
        "--try-again",
        p1.run,
      ]);
      expect(tryFromSurviving.run).toBe(`${p1.run}-try-3`);

      const whole = await studio.run((await planRemove(studio, p1.run)).yes);
      expect(whole.causeCode, whole.message).toBe("SUCCESS_COMPLETED");
      const none = await studio.run(p2.yes);
      expect(none.message).toContain("no new try can be made from it");
      expect(none.message).not.toContain("--try-again");
    } finally {
      rmSync(studio.home, { recursive: true, force: true });
    }
  });

  test("promise 14: removed meme and its running gag leave the next joke brief", async () => {
    const privateFolder = testFolder("remove-p14-priv-");
    const studio = skeleton({
      privateFolder,
      initialNow: Date.UTC(2026, 11, 15, 12, 0, 0),
    });
    try {
      const { run } = await makeApprovedMeme(studio, {
        concept: {
          caption: "GoneGagCaption99",
          scene: "A crab reads a tiny newspaper",
          size: "1024x1536",
          joke: {
            claims: "The tide is always right on time",
            shows: "The crab checks the tide table in the rain",
            target: ["situation"],
            benign: "both laugh at rainy beach days",
          },
        },
        extraFlags: ["--archetype", "dry-wit"],
      });
      await addReaction(studio, run, ["--from", "recipient", "--as", "loved"]);
      await addReaction(studio, run, ["--running-gag", "on"]);

      const briefBefore = await studio.run([
        "meme",
        "brief",
        "--archetype",
        "dry-wit",
      ]);
      expect(JSON.stringify(briefBefore.data)).toContain("GoneGagCaption99");

      const rp = await planRemove(studio, run);
      expect((await studio.run(rp.yes)).causeCode).toBe("SUCCESS_COMPLETED");

      const briefAfter = await studio.run([
        "meme",
        "brief",
        "--archetype",
        "dry-wit",
      ]);
      expect(briefAfter.causeCode).toBe("SUCCESS_UNCHANGED");
      expect(JSON.stringify(briefAfter.data)).not.toContain("GoneGagCaption99");
      expect(
        Reflect.get(
          Object(Reflect.get(Object(briefAfter.data), "reactions")),
          "unreadable",
        ),
      ).toEqual([]);
    } finally {
      rmSync(studio.home, { recursive: true, force: true });
      rmSync(privateFolder, { recursive: true, force: true });
    }
  });

  test("promise 16: handed-in picture stays where the person put it and its path is named", async () => {
    const handInDir = testFolder("remove-p16-handin-");
    const studio = skeleton({
      imageStudioPort: () => new HandedInImageStudio(handInDir, readBytes),
      initialNow: Date.UTC(2026, 11, 15, 12, 0, 0),
    });
    try {
      const handInFlags = [
        "--made-with",
        "drawing app",
        "--source-type",
        "digitalCreation",
      ];
      const p = await planMeme(studio, madeUpConcept, handInFlags);
      const expectedPath = join(handInDir, `${p.run}.png`);
      const pngBytes = createPictureBytes({
        width: 2,
        height: 2,
        colorType: 2,
        bitDepth: 8,
        interlace: 0,
      });
      mkdirSync(handInDir, { recursive: true });
      writeFileSync(expectedPath, pngBytes);
      expect((await studio.run(p.yes)).causeCode).toBe("SUCCESS_COMPLETED");

      const rp = await planRemove(studio, p.run);
      const done = await studio.run(rp.yes);
      expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
      expect(existsSync(expectedPath)).toBe(true);
      expect(readFileSync(expectedPath)).toEqual(Buffer.from(pngBytes));
      expect(done.message).toContain(expectedPath);
      expect(done.message).not.toContain("OpenAI's own copy");
      const again = await studio.run(rp.yes);
      expect(again.causeCode, again.message).toBe("SUCCESS_UNCHANGED");
      expect(again.message).toContain(expectedPath);
      const replanned = await planRemove(studio, p.run);
      expect(JSON.stringify(replanned.res.data)).toContain(expectedPath);

      const rawRun: unknown = JSON.parse(
        readFileSync(
          join(studio.stateRoot, "catalogue", "runs", `${p.run}.json`),
          "utf8",
        ),
      );
      const rawObj =
        typeof rawRun === "object" && rawRun !== null ? rawRun : {};
      expect(Object.keys(rawObj).toSorted()).toEqual([
        "askedBy",
        "deleted",
        "run",
      ]);
    } finally {
      rmSync(studio.home, { recursive: true, force: true });
      rmSync(handInDir, { recursive: true, force: true });
    }
  });

  test("promise 17 and scope refusals: new try or new Keep copy needs fresh yes; audio/unknown/damaged refused", async () => {
    const studio = skeleton({
      initialNow: Date.UTC(2026, 11, 15, 12, 0, 0),
    });
    try {
      await setTestSpendingCap(studio.stateRoot);
      await makePreview(studio, "run-audio-only");
      const audioRefused = await studio.run([
        "meme",
        "remove",
        "plan",
        "run-audio-only",
      ]);
      expect(audioRefused.causeCode).toBe("DOMAIN_RUN_USED");

      const unknownRefused = await studio.run([
        "meme",
        "remove",
        "plan",
        "run-missing-99",
      ]);
      expect(unknownRefused.causeCode).toBe("DOMAIN_RUN_UNKNOWN");

      const p1 = await planMeme(studio);
      expect((await studio.run(p1.yes)).causeCode).toBe("SUCCESS_COMPLETED");

      const removePlanBeforeTry2 = await planRemove(studio, p1.run);
      const p2 = await planMeme(studio, madeUpConcept, ["--try-again", p1.run]);
      expect((await studio.run(p2.yes)).causeCode).toBe("SUCCESS_COMPLETED");
      const staleTry = await studio.run(removePlanBeforeTry2.yes);
      expect(staleTry.causeCode).toBe("DOMAIN_YES_MISMATCH");

      const removePlanBeforeKeep = await planRemove(studio, p1.run);
      const prom = await planPromoteMeme(studio, `art-${p1.run}`);
      expect((await studio.run(prom.yes)).causeCode).toBe("SUCCESS_COMPLETED");
      const staleKeep = await studio.run(removePlanBeforeKeep.yes);
      expect(staleKeep.causeCode).toBe("DOMAIN_YES_MISMATCH");

      const runFile = join(
        studio.stateRoot,
        "catalogue",
        "runs",
        `${p2.run}.json`,
      );
      writeFileSync(runFile, "{broken");
      const damaged = await studio.run(["meme", "remove", "plan", p1.run]);
      expect(damaged.causeCode).toBe("DOMAIN_STATE_UNREADABLE");
    } finally {
      rmSync(studio.home, { recursive: true, force: true });
    }
  });
});
