import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { ArtifactKey, RunKey } from "../src/artifact/rules.ts";
import { Catalogue } from "../src/catalogue/catalogue.ts";
import { HandedInImageStudio } from "../src/handed-in/image-studio.ts";
import { readBytes } from "../src/shared/read-bytes.ts";
import {
  FakeImageStudio,
  noClearAnswer,
} from "./support/fakes/image-studio.ts";
import { FakeKeep } from "./support/fakes/keep.ts";
import { planRemove, snapshotTree } from "./support/meme-remove.ts";
import {
  fieldIn,
  handInFlags,
  madeUpConcept,
  makeHandInStudio,
  makePicture,
  planMeme,
  planPromoteMeme,
  samplePng,
  setTestSpendingCap,
  textIn,
} from "./support/meme.ts";
import { makePreview, skeleton } from "./support/skeleton.ts";

function runKeyOf(text: string): RunKey {
  const run = RunKey.parse(text);
  if (!run.ok) throw new Error(run.cause);
  return run.value;
}

async function makeInDoubt() {
  const imageStudio = new FakeImageStudio(noClearAnswer);
  const studio = skeleton({ imageStudio });
  await setTestSpendingCap(studio.stateRoot);
  const made = await planMeme(studio);
  const asked = await studio.run(made.yes);
  expect(asked.causeCode, asked.message).toBe("DOMAIN_IMAGE_IN_DOUBT");
  const run = RunKey.parse(made.run);
  if (!run.ok) throw new Error(run.cause);
  const catalogue = new Catalogue(join(studio.stateRoot, "catalogue"));
  const giveUp = ["meme", "make", "--run", made.run, "--give-up"];
  return { imageStudio, studio, made, run: run.value, catalogue, giveUp };
}

describe("giving up on a drawing with no clear answer", () => {
  test("after giving up and removing the meme, its cost still counts against the month", async () => {
    const { imageStudio, studio, made, run, catalogue, giveUp } =
      await makeInDoubt();
    const before = await studio.run(["spending", "show"]);
    expect(fieldIn(before.data, "totalUsCents")).toBe(7);

    const gaveUp = await studio.run(giveUp);
    expect(gaveUp.causeCode, gaveUp.message).toBe("SUCCESS_UNCHANGED");
    expect(gaveUp.message).toContain(`Gave up on ${made.run}`);
    expect(gaveUp.message).toContain("may still have been paid for");
    expect(gaveUp.message).toContain(`meme remove plan ${made.run}`);
    expect((await studio.run(["spending", "show"])).data).toEqual(before.data);

    const planned = await planRemove(studio, made.run);
    const done = await studio.run(planned.yes);
    expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
    expect((await studio.run(["spending", "show"])).data).toEqual(before.data);
    const back = catalogue.run(run);
    if (back.kind !== "found" || back.value.kind !== "left")
      throw new Error("The Run did not shrink.");
    expect(back.value.spending?.ending).toBe("in-doubt");
    expect(imageStudio.sent).toHaveLength(1);
    rmSync(studio.home, { recursive: true, force: true });
  });

  test("giving up never asks for a picture and changes no saved file", async () => {
    const { imageStudio, studio, catalogue, giveUp } = await makeInDoubt();
    const callsBefore = imageStudio.calls.length;
    const saved = snapshotTree(catalogue.root);
    const gaveUp = await studio.run(giveUp);
    expect(gaveUp.causeCode, gaveUp.message).toBe("SUCCESS_UNCHANGED");
    expect(snapshotTree(catalogue.root)).toEqual(saved);
    expect(
      imageStudio.calls
        .slice(callsBefore)
        .filter((call) => !call.startsWith("look ")),
    ).toEqual([]);
    rmSync(studio.home, { recursive: true, force: true });
  });

  test("the refusal of meme remove prints the exact give-up command for the try that is stuck", async () => {
    const imageStudio = new FakeImageStudio();
    const studio = skeleton({ imageStudio });
    const first = await makePicture(studio);
    const second = await planMeme(studio, madeUpConcept, [
      "--try-again",
      first,
    ]);
    imageStudio.answer = noClearAnswer;
    await studio.run(second.yes);
    const removal = await planRemove(studio, first);
    const refused = await studio.run(removal.yes);
    expect(refused.causeCode, refused.message).toBe("DOMAIN_RUN_UNRESOLVED");
    expect(refused.message).toContain(
      `meme make --run ${second.run} --give-up, then run meme remove plan ${first}`,
    );
    await studio.run(["meme", "make", "--run", second.run, "--give-up"]);
    const done = await studio.run((await planRemove(studio, first)).yes);
    expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
    rmSync(studio.home, { recursive: true, force: true });
  });

  test("a removal of one try is never pointed at the whole meme", async () => {
    const imageStudio = new FakeImageStudio();
    const studio = skeleton({ imageStudio });
    const first = await makePicture(studio);
    const second = await planMeme(studio, madeUpConcept, [
      "--try-again",
      first,
    ]);
    imageStudio.answer = noClearAnswer;
    await studio.run(second.yes);
    const removal = await planRemove(studio, second.run, true);
    const refused = await studio.run(removal.yes);
    const next = `meme remove plan ${second.run} --only-this-try`;
    expect(refused.message).toContain(`--give-up, then run ${next}.`);
    const gaveUp = await studio.run([
      "meme",
      "make",
      "--run",
      second.run,
      "--give-up",
    ]);
    expect(gaveUp.message).toContain("To remove only this try");
    expect(gaveUp.message).toContain("To remove the whole meme");
    rmSync(studio.home, { recursive: true, force: true });
  });

  test("while the picture is still being drawn, giving up and removing both refuse and change nothing", async () => {
    const imageStudio = new FakeImageStudio();
    const studio = skeleton({ imageStudio });
    await setTestSpendingCap(studio.stateRoot);
    const made = await planMeme(studio);
    const held = imageStudio.holdNextDraw();
    const drawing = studio.run(made.yes);
    await held.reached;
    const catalogue = join(studio.stateRoot, "catalogue");
    const saved = snapshotTree(catalogue);
    const removal = await planRemove(studio, made.run);
    for (const argv of [
      ["meme", "make", "--run", made.run, "--give-up"],
      removal.yes,
    ]) {
      const refused = await studio.run(argv);
      expect(refused.causeCode, refused.message).toBe("DOMAIN_CHANGE_HELD");
      expect(refused.message).toContain("is drawing a picture");
    }
    expect(snapshotTree(catalogue)).toEqual(saved);
    held.release();
    expect((await drawing).causeCode).toBe("SUCCESS_COMPLETED");
    rmSync(studio.home, { recursive: true, force: true });
  });
});

describe("giving up on a drawing cut off after it was sent", () => {
  test("a cost nobody settled still counts after the meme is removed", async () => {
    const imageStudio = new FakeImageStudio(noClearAnswer);
    const studio = skeleton({ imageStudio });
    await setTestSpendingCap(studio.stateRoot);
    const made = await planMeme(studio);
    const draw = imageStudio.draw.bind(imageStudio);
    imageStudio.draw = async (request, yes, signal) => {
      await draw(request, yes, signal);
      throw new Error("Made-up cut-off");
    };
    await studio.run(made.yes);
    const held = await studio.run(["spending", "show"]);
    expect(fieldIn(held.data, "heldUsCents")).toBe(7);
    await studio.run(["meme", "make", "--run", made.run, "--give-up"]);
    const done = await studio.run((await planRemove(studio, made.run)).yes);
    expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
    const month = await studio.run(["spending", "show"]);
    expect(fieldIn(month.data, "totalUsCents")).toBe(7);
    rmSync(studio.home, { recursive: true, force: true });
  });
});

describe("giving up when the image Studio has lost its files", () => {
  test("a cost that may have been paid still counts, and is said, after the meme is removed", async () => {
    const imageStudio = new FakeImageStudio(noClearAnswer);
    const studio = skeleton({ imageStudio });
    await setTestSpendingCap(studio.stateRoot);
    const made = await planMeme(studio);
    const draw = imageStudio.draw.bind(imageStudio);
    imageStudio.draw = async (request, yes, signal) => {
      await draw(request, yes, signal);
      throw new Error("Made-up cut-off");
    };
    await studio.run(made.yes);
    imageStudio.loseRun(made.run);
    expect(await imageStudio.reopen().hasRunFolder(runKeyOf(made.run))).toBe(
      false,
    );
    const gaveUp = await studio.run([
      "meme",
      "make",
      "--run",
      made.run,
      "--give-up",
    ]);
    expect(gaveUp.message).toContain("may still have been paid for");
    const done = await studio.run((await planRemove(studio, made.run)).yes);
    expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
    const month = await studio.run(["spending", "show"]);
    expect(fieldIn(month.data, "totalUsCents")).toBe(7);
    rmSync(studio.home, { recursive: true, force: true });
  });
});

describe("giving up on a drawing cut off before it was sent", () => {
  test("nothing is sent, and the removed meme costs nothing", async () => {
    const imageStudio = new FakeImageStudio();
    const studio = skeleton({ imageStudio });
    await setTestSpendingCap(studio.stateRoot);
    const made = await planMeme(studio);
    const draw = imageStudio.draw.bind(imageStudio);
    imageStudio.draw = () => Promise.reject(new Error("Made-up cut-off"));
    const cut = await studio.run(made.yes);
    expect(cut.causeCode, cut.message).toBe("DOMAIN_CHANGE_UNCONFIRMED");
    imageStudio.draw = draw;
    const stuck = await studio.run((await planRemove(studio, made.run)).yes);
    expect(stuck.causeCode, stuck.message).toBe("DOMAIN_RUN_UNRESOLVED");

    const gaveUp = await studio.run([
      "meme",
      "make",
      "--run",
      made.run,
      "--give-up",
    ]);
    expect(gaveUp.message).toContain(`Gave up on ${made.run}`);
    expect(gaveUp.message).not.toContain("paid for");
    const done = await studio.run((await planRemove(studio, made.run)).yes);
    expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
    expect(imageStudio.sent).toHaveLength(0);
    const month = await studio.run(["spending", "show"]);
    expect(fieldIn(month.data, "totalUsCents")).toBe(0);
    rmSync(studio.home, { recursive: true, force: true });
  });
});

describe("giving up on an upload that was cut off", () => {
  test("nothing is uploaded, and the part-made Drive copy leaves with the meme", async () => {
    const keep = new FakeKeep({ rateLimitPuts: 1 });
    const studio = skeleton({ keep });
    const run = await makePicture(studio);
    const promoted = await planPromoteMeme(studio, `art-${run}`);
    await studio.run(promoted.yes);
    keep.addUnfinished(promoted.fingerprint);
    const giveUp = ["artifact", "promote", `art-${run}`, "--give-up"];
    const refused = await studio.run((await planRemove(studio, run)).yes);
    expect(refused.causeCode, refused.message).toBe("DOMAIN_RUN_UNRESOLVED");
    expect(refused.message).toContain(giveUp.join(" "));

    const saved = snapshotTree(join(studio.stateRoot, "catalogue"));
    const calls = keep.calls.length;
    const gaveUp = await studio.run(giveUp);
    expect(gaveUp.causeCode, gaveUp.message).toBe("SUCCESS_UNCHANGED");
    expect(gaveUp.message).toContain(`Gave up on approving art-${run}`);
    expect(keep.calls).toHaveLength(calls);
    expect(snapshotTree(join(studio.stateRoot, "catalogue"))).toEqual(saved);
    const done = await studio.run((await planRemove(studio, run)).yes);
    expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
    expect(done.message).toContain("moved to Drive's bin");
    expect(keep.puts).toHaveLength(0);
    rmSync(studio.home, { recursive: true, force: true });
  });
});

describe("giving up on a change that stopped at its last step", () => {
  test("works when the picture already became final", async () => {
    const studio = skeleton({ keep: new FakeKeep({ rateLimitPuts: 1 }) });
    const run = RunKey.parse(await makePicture(studio));
    if (!run.ok) throw new Error(run.cause);
    const key = ArtifactKey.forRun(run.value);
    const promoted = await planPromoteMeme(studio, key.text);
    await studio.run(promoted.yes);
    const catalogue = new Catalogue(join(studio.stateRoot, "catalogue"));
    const found = catalogue.artifact(key);
    if (found.kind !== "found") throw new Error("The Artifact is missing.");
    await catalogue.writeArtifact({
      ...found.value,
      stage: "final",
      kept: {
        name: promoted.fingerprint,
        contentHash: promoted.fingerprint,
        place: "made-up-place",
      },
    });
    const gaveUp = await studio.run([
      "artifact",
      "promote",
      key.text,
      "--give-up",
    ]);
    expect(gaveUp.message).toContain(`Gave up on approving ${key.text}`);
    rmSync(studio.home, { recursive: true, force: true });
  });

  test("says nothing about paying for a handed-in picture", async () => {
    const studio = makeHandInStudio();
    const made = await planMeme(studio, madeUpConcept, handInFlags);
    mkdirSync(join(studio.stateRoot, "hand-in"), { recursive: true });
    writeFileSync(textIn(made.plan.data, "path"), samplePng(2));
    const artifacts = join(studio.stateRoot, "catalogue", "artifacts");
    mkdirSync(artifacts, { recursive: true, mode: 0o700 });
    chmodSync(artifacts, 0o500);
    const cut = await studio.run(made.yes);
    chmodSync(artifacts, 0o700);
    expect(cut.causeCode, cut.message).toBe("DOMAIN_CHANGE_UNCONFIRMED");
    const gaveUp = await studio.run([
      "meme",
      "make",
      "--run",
      made.run,
      "--give-up",
    ]);
    expect(gaveUp.message).toContain(`Gave up on ${made.run}`);
    expect(gaveUp.message).not.toContain("paid for");
    const done = await studio.run((await planRemove(studio, made.run)).yes);
    expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
    rmSync(studio.home, { recursive: true, force: true });
  });
});

describe("a meme still waiting for its handed-in picture", () => {
  test("can be removed straight away, and leaves no unfinished change", async () => {
    const studio = makeHandInStudio();
    const made = await planMeme(studio, madeUpConcept, handInFlags);
    const waiting = await studio.run(made.yes);
    expect(waiting.causeCode, waiting.message).toBe("DOMAIN_IMAGE_WAITING");
    expect(waiting.transactionState).toBe("completed");
    const report = await studio.run(["state", "report"]);
    expect(fieldIn(report.data, "unfinished")).toEqual([]);
    const planned = await planRemove(studio, made.run);
    const place = textIn(made.plan.data, "path");
    expect(JSON.stringify(planned.res.data)).not.toContain(place);
    const done = await studio.run(planned.yes);
    expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
    expect(done.message).not.toContain("left where you put it");
    rmSync(studio.home, { recursive: true, force: true });
  });

  test("names a picture that is there but could not be used, and leaves it", async () => {
    const studio = makeHandInStudio();
    const made = await planMeme(studio, madeUpConcept, handInFlags);
    const place = textIn(made.plan.data, "path");
    mkdirSync(join(studio.stateRoot, "hand-in"), { recursive: true });
    writeFileSync(place, "not a picture");
    const waiting = await studio.run(made.yes);
    expect(waiting.causeCode, waiting.message).toBe("DOMAIN_IMAGE_WAITING");
    const planned = await planRemove(studio, made.run);
    expect(JSON.stringify(planned.res.data)).toContain(place);
    const done = await studio.run(planned.yes);
    expect(done.message).toContain(`left where you put it (${place})`);
    expect(readFileSync(place, "utf8")).toBe("not a picture");
    rmSync(studio.home, { recursive: true, force: true });
  });
});

describe("a give-up that has nothing to give up", () => {
  test("says so and changes nothing, for a finished picture, an unknown Run and a removed one", async () => {
    const studio = skeleton();
    const run = await makePicture(studio);
    for (const argv of [
      ["meme", "make", "--run", run, "--give-up"],
      ["artifact", "promote", `art-${run}`, "--give-up"],
    ]) {
      const none = await studio.run(argv);
      expect(none.causeCode, none.message).toBe("SUCCESS_UNCHANGED");
      expect(none.message).toContain("no unfinished");
      expect(none.message).not.toContain("Gave up");
    }
    const unknown = await studio.run([
      "meme",
      "make",
      "--run",
      "run-never-made",
      "--give-up",
    ]);
    expect(unknown.causeCode).toBe("DOMAIN_RUN_UNKNOWN");
    await studio.run((await planRemove(studio, run)).yes);
    const removed = await studio.run([
      "meme",
      "make",
      "--run",
      run,
      "--give-up",
    ]);
    expect(removed.causeCode, removed.message).toBe("DOMAIN_RUN_USED");
    rmSync(studio.home, { recursive: true, force: true });
  });

  test("refuses an audio Artifact, and a Run that another image Studio drew", async () => {
    const { studio, giveUp } = await makeInDoubt();
    const audio = await makePreview(studio, "run-audio");
    const refused = await studio.run([
      "artifact",
      "promote",
      audio,
      "--give-up",
    ]);
    expect(refused.causeCode, refused.message).toBe("DOMAIN_YES_UNEXPECTED");
    const other = skeleton({
      stateFolder: studio.stateRoot,
      imageStudioPort: () => new HandedInImageStudio(studio.home, readBytes),
    });
    const wrong = await other.run(giveUp);
    expect(wrong.causeCode, wrong.message).toBe("DOMAIN_RUN_USED");
    expect(wrong.message).toContain("nothing was given up");
    rmSync(studio.home, { recursive: true, force: true });
    rmSync(other.home, { recursive: true, force: true });
  });

  test("a damaged Run record refuses", async () => {
    const { studio, made, run, catalogue, giveUp } = await makeInDoubt();
    writeFileSync(catalogue.runPath(run), "{");
    const refused = await studio.run(giveUp);
    expect(refused.causeCode, refused.message).toBe("DOMAIN_STATE_UNREADABLE");
    expect(refused.message).toContain(made.run);
    rmSync(studio.home, { recursive: true, force: true });
  });
});

describe("the flags of meme make", () => {
  test("a missing Concept or yes asks for nothing, and --give-up takes no yes", async () => {
    const imageStudio = new FakeImageStudio();
    const studio = skeleton({ imageStudio });
    const { path, run, yes } = await planMeme(studio);
    const base = ["meme", "make", "--run", run];
    const noConcept = await studio.run(base);
    expect(noConcept.causeCode).toBe("DOMAIN_CONCEPT_UNREADABLE");
    const noYes = await studio.run([...base, "--concept", path]);
    expect(noYes.causeCode).toBe("DOMAIN_YES_MISMATCH");
    const both = await studio.run([...yes, "--give-up"]);
    expect(both.causeCode).toBe("USAGE_INVALID_INVOCATION");
    expect(imageStudio.sent).toHaveLength(0);
    rmSync(studio.home, { recursive: true, force: true });
  });
});
