import { describe, expect, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ArtifactKey, RunKey } from "../src/artifact/rules.ts";
import { Catalogue } from "../src/catalogue/catalogue.ts";
import { FakeImageStudio } from "./support/fakes/image-studio.ts";
import { FakeKeep } from "./support/fakes/keep.ts";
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
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

describe("meme remove recovery (promises 6, 7)", () => {
  test("promise 6 ordering: anchor record shrinks last, and artifact record stays until Drive copy is binned", async () => {
    const privateFolder = testFolder("remove-p6-order-");
    const keep = new FakeKeep();
    const imageStudio = new FakeImageStudio();
    const studio = skeleton({
      privateFolder,
      imageStudioPort: () => imageStudio,
      keepPort: keep,
      initialNow: Date.UTC(2026, 11, 15, 10, 0, 0),
    });
    try {
      await setTestSpendingCap(studio.stateRoot, "5.00");
      const p1 = await planMeme(studio, madeUpConcept);
      expect((await studio.run(p1.yes)).causeCode).toBe("SUCCESS_COMPLETED");
      const p2 = await planMeme(studio, madeUpConcept, ["--try-again", p1.run]);
      expect((await studio.run(p2.yes)).causeCode).toBe("SUCCESS_COMPLETED");
      const prom1 = await planPromoteMeme(studio, `art-${p1.run}`);
      expect((await studio.run(prom1.yes)).causeCode).toBe("SUCCESS_COMPLETED");
      const prom2 = await planPromoteMeme(studio, `art-${p2.run}`);
      expect((await studio.run(prom2.yes)).causeCode).toBe("SUCCESS_COMPLETED");

      const cat = new Catalogue(join(studio.stateRoot, "catalogue"));
      const r1Key = RunKey.parse(p1.run);
      const r2Key = RunKey.parse(p2.run);
      if (!r1Key.ok || !r2Key.ok) throw new Error("Expected keys");
      const art1Path = cat.artifactPath(ArtifactKey.forRun(r1Key.value));
      const art2Path = cat.artifactPath(ArtifactKey.forRun(r2Key.value));
      const run2Path = cat.runPath(r2Key.value);

      const observations: string[] = [];
      keep.onBin = () => {
        const r2State = cat.run(r2Key.value);
        const r2Active =
          r2State.kind === "found" && r2State.value.kind === "active";
        observations.push(
          `drive:art1=${String(existsSync(art1Path))},art2=${String(existsSync(art2Path))},run2Active=${String(r2Active)}`,
        );
      };
      imageStudio.onRemove = (run) => {
        const r2Now = cat.run(r2Key.value);
        observations.push(
          `studio:${run.text}:run2Active=${String(r2Now.kind === "found" && r2Now.value.kind === "active")}`,
        );
      };

      const planned = await planRemove(studio, p1.run);
      const done = await studio.run(planned.yes);
      expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
      expect(observations).toEqual([
        "drive:art1=true,art2=true,run2Active=true",
        "drive:art1=true,art2=true,run2Active=true",
        `studio:${p1.run}:run2Active=true`,
        `studio:${p2.run}:run2Active=true`,
      ]);
      expect(existsSync(run2Path)).toBe(true);
    } finally {
      rmSync(studio.home, { recursive: true, force: true });
      rmSync(privateFolder, { recursive: true, force: true });
    }
  });

  test("promise 7: each place failing in turn stops command, names place/repair/what is left, and same command finishes", async () => {
    const privateFolder = testFolder("remove-p7-priv-");
    const keep = new FakeKeep();
    const imageStudio = new FakeImageStudio();
    const studio = skeleton({
      privateFolder,
      imageStudioPort: () => imageStudio,
      keepPort: keep,
      initialNow: Date.UTC(2026, 11, 15, 10, 0, 0),
    });
    try {
      const { run } = await makeApprovedMeme(studio);
      await addReaction(studio, run, ["--from", "recipient", "--as", "loved"]);
      const planned = await planRemove(studio, run);

      keep.binRefusal = {
        cause: "Drive quota paused",
        repair: "Wait a minute and run meme remove again.",
      };
      const failDrive = await studio.run(planned.yes);
      expect(failDrive.outcome).toBe("failed");
      expect(failDrive.message).toContain("drive");
      expect(failDrive.message).toContain("Drive quota paused");
      expect(failDrive.message).toContain("Left:");
      expect(failDrive.message).toContain(planned.yes.join(" "));
      expect(
        existsSync(
          join(privateFolder, "reactions", `art-${run}.recipient.json`),
        ),
      ).toBe(true);
      expect(
        existsSync(
          join(studio.stateRoot, "catalogue", "artifacts", `art-${run}.json`),
        ),
      ).toBe(true);

      keep.binRefusal = null;
      imageStudio.removeAnswer = {
        kind: "refused",
        path: `/fake/studio/runs/${run}`,
        cause: "Permission denied on run folder",
        repair: "Check permissions and run meme remove again.",
      };
      const failStudio = await studio.run(planned.yes);
      expect(
        failStudio.outcome,
        `${failStudio.causeCode}: ${failStudio.message}`,
      ).toBe("failed");
      expect(failStudio.message).toContain("image-studio");
      expect(failStudio.message).toContain("Permission denied on run folder");
      expect(failStudio.message).toContain("Left:");
      expect(
        existsSync(
          join(studio.stateRoot, "catalogue", "artifacts", `art-${run}.json`),
        ),
      ).toBe(true);

      imageStudio.removeAnswer = undefined;
      const finished = await studio.run(planned.yes);
      expect(finished.causeCode, finished.message).toBe("SUCCESS_COMPLETED");
    } finally {
      rmSync(studio.home, { recursive: true, force: true });
      rmSync(privateFolder, { recursive: true, force: true });
    }
  });
});
