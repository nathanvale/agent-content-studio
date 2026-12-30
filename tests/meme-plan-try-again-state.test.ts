import { describe, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { HandedInImageStudio } from "../src/handed-in/image-studio.ts";
import { readBytes } from "../src/shared/read-bytes.ts";
import {
  fieldIn,
  handInFlags,
  setTestSpendingCap,
  textIn,
  writeConcept,
} from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

const sampleConcept = {
  caption: "Low tide, high hopes",
  scene: "A crab holds a tiny umbrella on a wide beach.",
  size: "1024x1024",
};

describe("meme make plan --try-again on in-doubt and drawing Runs", () => {
  test("Promise 13: warns on in-doubt and drawing without changing digest, and never asks a hand-in image Studio", async () => {
    const doubtStudio = skeleton();
    await setTestSpendingCap(doubtStudio.stateRoot);
    doubtStudio.fakes.imageStudio.answer = {
      kind: "in-doubt",
      causeCode: "no-answer",
      message: "No answer came in time",
      sent: true,
      paid: "unknown",
    };
    const conceptPath = writeConcept(doubtStudio, sampleConcept);
    const plan1 = await doubtStudio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      conceptPath,
    ]);
    expect(plan1.causeCode).toBe("SUCCESS_UNCHANGED");
    const run1 = textIn(plan1.data, "run");
    const yes1 = fieldIn(plan1.data, "yesCommand");
    if (!Array.isArray(yes1)) throw new Error("Missing yesCommand");
    const make1 = await doubtStudio.run(yes1.map(String));
    expect(make1.causeCode).toBe("DOMAIN_IMAGE_IN_DOUBT");

    const doubtTry2 = await doubtStudio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      conceptPath,
      "--try-again",
      run1,
    ]);
    expect(doubtTry2.causeCode).toBe("SUCCESS_UNCHANGED");
    expect(doubtTry2.message).toMatch(/may already have been paid for/i);
    expect(doubtTry2.message).toMatch(/usage page/i);
    const doubtTryAgain = fieldIn(doubtTry2.data, "tryAgain");
    expect(doubtTryAgain).toMatchObject({
      meme: run1,
      number: 2,
      from: run1,
      fromState: "in-doubt",
    });
    expect(textIn(doubtTryAgain, "note")).toMatch(/usage page/i);

    const cleanStudio = skeleton();
    await setTestSpendingCap(cleanStudio.stateRoot);
    const cleanConceptPath = writeConcept(cleanStudio, sampleConcept);
    const cleanPlan1 = await cleanStudio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      cleanConceptPath,
    ]);
    const cleanYes1 = fieldIn(cleanPlan1.data, "yesCommand");
    if (!Array.isArray(cleanYes1)) throw new Error("Missing yesCommand");
    expect((await cleanStudio.run(cleanYes1.map(String))).causeCode).toBe(
      "SUCCESS_COMPLETED",
    );
    const cleanTry2 = await cleanStudio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      cleanConceptPath,
      "--try-again",
      run1,
    ]);
    expect(cleanTry2.causeCode).toBe("SUCCESS_UNCHANGED");
    expect(textIn(doubtTry2.data, "fingerprint")).toBe(
      textIn(cleanTry2.data, "fingerprint"),
    );

    const drawingStudio = skeleton();
    await setTestSpendingCap(drawingStudio.stateRoot);
    const drawingConceptPath = writeConcept(drawingStudio, sampleConcept);
    const dPlan1 = await drawingStudio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      drawingConceptPath,
    ]);
    const dRun1 = textIn(dPlan1.data, "run");
    const dYes1 = fieldIn(dPlan1.data, "yesCommand");
    if (!Array.isArray(dYes1)) throw new Error("Missing yesCommand");
    const held = drawingStudio.fakes.imageStudio.holdNextDraw();
    const pendingMake = drawingStudio.run(dYes1.map(String));
    await held.reached;
    const drawingTry2 = await drawingStudio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      drawingConceptPath,
      "--try-again",
      dRun1,
    ]);
    held.release();
    await pendingMake;
    expect(drawingTry2.causeCode).toBe("SUCCESS_UNCHANGED");
    expect(drawingTry2.message).toMatch(/wait/i);
    const drawingTryAgain = fieldIn(drawingTry2.data, "tryAgain");
    expect(drawingTryAgain).toMatchObject({
      meme: dRun1,
      number: 2,
      from: dRun1,
      fromState: "drawing",
    });
    expect(textIn(drawingTryAgain, "note")).toMatch(/wait/i);

    const handInRoot = testFolder("acs-one-handin-");
    try {
      let handInLookCalled = false;
      const realHandIn = new HandedInImageStudio(
        join(handInRoot, "hand-in"),
        readBytes,
      );
      const spyHandIn = {
        capabilities: realHandIn.capabilities,
        look: (run: Parameters<HandedInImageStudio["look"]>[0]) => {
          handInLookCalled = true;
          return realHandIn.look(run);
        },
        draw: (
          request: Parameters<HandedInImageStudio["draw"]>[0],
          yes: Parameters<HandedInImageStudio["draw"]>[1],
          signal: Parameters<HandedInImageStudio["draw"]>[2],
        ) => realHandIn.draw(request, yes, signal),
        hasRunFolder: (run: Parameters<HandedInImageStudio["look"]>[0]) =>
          realHandIn.hasRunFolder(run),
        busy: () => realHandIn.busy(),
        remove: (run: Parameters<HandedInImageStudio["remove"]>[0]) =>
          realHandIn.remove(run),
      };
      const handInStudio = skeleton({
        imageStudioPort: () => spyHandIn,
      });
      const hConceptPath = writeConcept(handInStudio, sampleConcept);
      const hPlan1 = await handInStudio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        hConceptPath,
        ...handInFlags,
      ]);
      const hRun1 = textIn(hPlan1.data, "run");
      const hYes1 = fieldIn(hPlan1.data, "yesCommand");
      if (!Array.isArray(hYes1)) throw new Error("Missing yesCommand");
      await handInStudio.run(hYes1.map(String));
      handInLookCalled = false;
      const hTry2 = await handInStudio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        hConceptPath,
        "--try-again",
        hRun1,
        ...handInFlags,
      ]);
      expect(hTry2.causeCode).toBe("SUCCESS_UNCHANGED");
      expect(handInLookCalled).toBe(false);
    } finally {
      rmSync(handInRoot, { recursive: true, force: true });
    }
  });
});
