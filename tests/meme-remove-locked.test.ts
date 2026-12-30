import { describe, expect, test } from "bun:test";
import { chmodSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Catalogue } from "../src/catalogue/catalogue.ts";
import { FakeImageStudio } from "./support/fakes/image-studio.ts";
import { FakeKeep } from "./support/fakes/keep.ts";
import {
  addReaction,
  makeApprovedMeme,
  planRemove,
} from "./support/meme-remove.ts";
import {
  completeHandInRun,
  handInFlags,
  madeUpConcept,
  makeHandInStudio,
  makePicture,
  planMeme,
  textIn,
} from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

function leftIn(message: string): string {
  const parts = message.split(" Left: ");
  if (parts.length !== 2) throw new Error(`No list in: ${message}`);
  return parts[1] ?? "";
}

describe("a folder that locks part way through a removal", () => {
  test("hides nothing: a Concept and its part-written twin are still named", async () => {
    const imageStudio = new FakeImageStudio();
    const studio = skeleton({ imageStudio, keep: new FakeKeep() });
    const run = await makePicture(studio);
    const { root } = new Catalogue(join(studio.stateRoot, "catalogue"));
    const concepts = join(root, "concepts");
    const partial = join(concepts, `.art-${run}.json.tmp-1`);
    writeFileSync(partial, "made-up private words");
    const { yes } = await planRemove(studio, run);
    imageStudio.onRemove = () => {
      chmodSync(concepts, 0o000);
    };
    const stopped = await studio.run(yes);
    chmodSync(concepts, 0o700);
    expect(stopped.outcome, stopped.message).not.toBe("success");
    const named = leftIn(stopped.message);
    expect(named).toContain(join(concepts, `art-${run}.json`));
    expect(named).toContain(partial);
    imageStudio.onRemove = undefined;
    const done = await studio.run(yes);
    expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
    rmSync(studio.home, { recursive: true, force: true });
  });

  test("hides no Reaction, and names none that already left", async () => {
    const privateFolder = testFolder("remove-locked-");
    const imageStudio = new FakeImageStudio();
    const keep = new FakeKeep();
    const studio = skeleton({ privateFolder, imageStudio, keep });
    const { run } = await makeApprovedMeme(studio);
    await addReaction(studio, run, ["--from", "recipient", "--as", "loved"]);
    const reactions = join(privateFolder, "reactions");
    const note = join(reactions, `art-${run}.recipient.json`);
    const { yes } = await planRemove(studio, run);
    keep.onBin = () => {
      chmodSync(reactions, 0o000);
    };
    const first = await studio.run(yes);
    chmodSync(reactions, 0o700);
    expect(first.outcome, first.message).not.toBe("success");
    expect(leftIn(first.message)).toContain(note);

    const concepts = join(studio.stateRoot, "catalogue", "concepts");
    keep.onBin = undefined;
    imageStudio.onRemove = () => {
      chmodSync(reactions, 0o000);
      chmodSync(concepts, 0o500);
    };
    const second = await studio.run(yes);
    chmodSync(reactions, 0o700);
    chmodSync(concepts, 0o700);
    expect(second.outcome, second.message).not.toBe("success");
    expect(second.message).toContain(`Reaction note ${note}`);
    expect(leftIn(second.message)).not.toContain(note);
    rmSync(studio.home, { recursive: true, force: true });
    rmSync(privateFolder, { recursive: true, force: true });
  });
});

describe("a handed-in picture when a removal stops after it was left", () => {
  test("is named once", async () => {
    const studio = makeHandInStudio();
    const made = await planMeme(studio, madeUpConcept, handInFlags);
    const place = textIn(made.plan.data, "path");
    await completeHandInRun(studio, made.yes, place, 7);
    const { yes } = await planRemove(studio, made.run);
    const concepts = join(studio.stateRoot, "catalogue", "concepts");
    chmodSync(concepts, 0o500);
    const stopped = await studio.run(yes);
    chmodSync(concepts, 0o700);
    expect(stopped.outcome, stopped.message).not.toBe("success");
    expect(stopped.message.split(place)).toHaveLength(2);
    rmSync(studio.home, { recursive: true, force: true });
  });
});
