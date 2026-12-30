import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { RunKey } from "../src/artifact/rules.ts";
import {
  artifactJson,
  parseArtifact,
} from "../src/catalogue/artifact-record.ts";
import { stateWords, studioState } from "../src/commands/meme-state.ts";
import { fieldOf } from "../src/pack/rules.ts";
import { FakeImageStudio } from "./support/fakes/image-studio.ts";
import { planMeme, setTestSpendingCap } from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";

describe("E: costFrom estimate says about, real cost does not, and old records open unchanged", () => {
  test("E1: estimate cost says about in meme make and meme look with kind estimate, while real cost omits costFrom and says real", async () => {
    const estimateFake = new FakeImageStudio();
    estimateFake.costFrom = "estimate";
    const estimateStudio = skeleton({ imageStudio: estimateFake });
    await setTestSpendingCap(estimateStudio.stateRoot);
    const estPlan = await planMeme(estimateStudio);
    const estMade = await estimateStudio.run(estPlan.yes);
    expect(estMade.causeCode, estMade.message).toBe("SUCCESS_COMPLETED");
    expect(estMade.message).toContain("It cost about 6.4 US cents.");
    expect(estMade.data).toMatchObject({
      cost: { kind: "estimate", usCents: 6.4 },
    });

    const estLook = await estimateStudio.run(["meme", "look", estPlan.run]);
    expect(estLook.message).toContain("about 6.4 US cents");
    expect(estLook.data).toMatchObject({
      cost: { kind: "estimate", usCents: 6.4 },
    });

    const estArtPath = join(
      estimateStudio.stateRoot,
      "catalogue",
      "artifacts",
      `art-${estPlan.run}.json`,
    );
    const estStored: unknown = JSON.parse(readFileSync(estArtPath, "utf8"));
    expect(fieldOf(fieldOf(estStored, "provenance"), "costFrom")).toBe(
      "estimate",
    );
    const estParsed = parseArtifact(estStored);
    expect(estParsed?.kind).toBe("meme-image");
    if (
      estParsed?.kind === "meme-image" &&
      estParsed.provenance.kind === "drawn"
    )
      expect(estParsed.provenance.costFrom).toBe("estimate");

    const realFake = new FakeImageStudio();
    realFake.costFrom = "usage";
    const realStudio = skeleton({ imageStudio: realFake });
    await setTestSpendingCap(realStudio.stateRoot);
    const realPlan = await planMeme(realStudio);
    const realMade = await realStudio.run(realPlan.yes);
    expect(realMade.causeCode, realMade.message).toBe("SUCCESS_COMPLETED");
    expect(realMade.message).toContain("It cost 6.4 US cents.");
    expect(realMade.message).not.toContain("about");
    expect(realMade.data).toMatchObject({
      cost: { kind: "real", usCents: 6.4 },
    });

    const realLook = await realStudio.run(["meme", "look", realPlan.run]);
    expect(realLook.message).not.toContain("about");
    expect(realLook.data).toMatchObject({
      cost: { kind: "real", usCents: 6.4 },
    });

    const realArtPath = join(
      realStudio.stateRoot,
      "catalogue",
      "artifacts",
      `art-${realPlan.run}.json`,
    );
    const realRawText = readFileSync(realArtPath, "utf8");
    expect(realRawText).not.toContain("costFrom");
    const legacyParsed = parseArtifact(JSON.parse(realRawText));
    expect(legacyParsed).toBeDefined();
    if (legacyParsed !== undefined)
      expect(JSON.stringify(artifactJson(legacyParsed))).not.toContain(
        "costFrom",
      );

    const parsedRun = RunKey.parse("run-est-unsaved");
    if (!parsedRun.ok) throw new Error(parsedRun.cause);
    const unsavedEstimate = {
      kind: "done" as const,
      form: "drawn" as const,
      image: new Uint8Array([1]),
      sent: {
        caption: "Low tide",
        prompt: "Crab",
        size: "1024x1024" as const,
        quality: "medium" as const,
        references: [],
      },
      usage: { usCents: 10, costFrom: "estimate" as const },
    };
    const words = stateWords(parsedRun.value, unsavedEstimate);
    expect(words.message).toContain("about 10 US cents");
    expect(studioState(unsavedEstimate, words).cost).toEqual({
      kind: "estimate",
      usCents: 10,
    });
  });
});
