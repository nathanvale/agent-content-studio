import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RunKey } from "../src/artifact/rules.ts";
import { Catalogue } from "../src/catalogue/catalogue.ts";
import { HandedInImageStudio } from "../src/handed-in/image-studio.ts";
import type { KeepPort } from "../src/shared/ports.ts";
import { readBytes } from "../src/shared/read-bytes.ts";
import {
  FakeImageStudio,
  noClearAnswer,
} from "./support/fakes/image-studio.ts";
import { FakeKeep } from "./support/fakes/keep.ts";
import {
  addReaction,
  makeApprovedMeme,
  planRemove,
} from "./support/meme-remove.ts";
import {
  handInFlags,
  madeUpConcept,
  makePicture,
  planMeme,
  planPromoteMeme,
  samplePng,
  setTestSpendingCap,
} from "./support/meme.ts";
import { createPictureBytes } from "./support/picture-bytes.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

function runKey(text: string): RunKey {
  const parsed = RunKey.parse(text);
  if (!parsed.ok) throw new Error(parsed.cause);
  return parsed.value;
}

class KeepWithoutFolder extends FakeKeep {
  folderIsLost = false;
  override ready(): ReturnType<KeepPort["ready"]> {
    return this.folderIsLost
      ? Promise.resolve({
          kind: "refused",
          cause: "The Keep folder is in Drive's bin",
          repair: "Bring it back",
          folderProblem: "in-bin",
        })
      : super.ready();
  }
}

describe("a removal touches only its own meme", () => {
  test("two identical handed-in memes share a Drive copy, and it moves to the bin only with the last one", async () => {
    const handInDir = testFolder("remove-shared-handin-");
    const studio = skeleton({
      imageStudioPort: () => new HandedInImageStudio(handInDir, readBytes),
      initialNow: Date.UTC(2026, 11, 15, 12, 0, 0),
    });
    const picture = createPictureBytes({
      width: 2,
      height: 2,
      colorType: 2,
      bitDepth: 8,
      interlace: 0,
    });
    const makeIdentical = async () => {
      const planned = await planMeme(studio, madeUpConcept, [
        "--made-with",
        "drawing app",
        "--source-type",
        "digitalCreation",
      ]);
      writeFileSync(join(handInDir, `${planned.run}.png`), picture);
      await studio.run(planned.yes);
      const promoted = await planPromoteMeme(studio, `art-${planned.run}`);
      const done = await studio.run(promoted.yes);
      expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
      return planned.run;
    };
    const first = await makeIdentical();
    const second = await makeIdentical();
    const places = join(studio.stateRoot, "catalogue", "keep-places");
    const placesBefore = readdirSync(places);
    expect(placesBefore).toHaveLength(1);

    const firstPlan = await planRemove(studio, first);
    const removedFirst = await studio.run(firstPlan.yes);
    expect(removedFirst.causeCode, removedFirst.message).toBe(
      "SUCCESS_COMPLETED",
    );
    expect(removedFirst.message).toContain(`art-${second} also uses`);
    expect(readdirSync(places)).toEqual(placesBefore);
    const checked = await studio.run(["keep", "check"]);
    expect(checked.message).toContain("is valid");

    const secondPlan = await planRemove(studio, second);
    const removedSecond = await studio.run(secondPlan.yes);
    expect(removedSecond.message).toContain("moved to Drive's bin");
    expect(readdirSync(places)).toEqual([]);
    rmSync(studio.home, { recursive: true, force: true });
    rmSync(handInDir, { recursive: true, force: true });
  });

  test("a Drive copy that an identical meme's unfinished approval needs stays", async () => {
    const handInDir = testFolder("remove-cut-off-twin-");
    const keep = new FakeKeep();
    const studio = skeleton({
      keep,
      imageStudioPort: () => new HandedInImageStudio(handInDir, readBytes),
    });
    const makePreview = async () => {
      const planned = await planMeme(studio, madeUpConcept, handInFlags);
      writeFileSync(join(handInDir, `${planned.run}.png`), samplePng(1));
      await studio.run(planned.yes);
      return planned.run;
    };
    const first = await makePreview();
    const second = await makePreview();
    const approved = await planPromoteMeme(studio, `art-${first}`);
    await studio.run(approved.yes);
    const twin = await planPromoteMeme(studio, `art-${second}`);
    expect(twin.fingerprint).toBe(approved.fingerprint);
    const removal = await planRemove(studio, first);
    const done = await studio.run(removal.yes);
    expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
    expect(done.message).toContain(`art-${second} also uses`);
    expect(keep.calls.filter((call) => call.startsWith("bin "))).toEqual([]);
    const finished = await studio.run(twin.yes);
    expect(finished.causeCode, finished.message).toBe("SUCCESS_COMPLETED");
    expect(keep.puts).toHaveLength(1);
    const last = await studio.run((await planRemove(studio, second)).yes);
    expect(last.message).toContain("moved to Drive's bin");
    rmSync(studio.home, { recursive: true, force: true });
    rmSync(handInDir, { recursive: true, force: true });
  });

  test("a damaged record that may share the Drive copy refuses the plan", async () => {
    const studio = skeleton();
    const { run } = await makeApprovedMeme(studio);
    const { artifact } = await makeApprovedMeme(studio);
    writeFileSync(
      join(studio.stateRoot, "catalogue", "artifacts", `${artifact}.json`),
      "{",
    );
    const refused = await studio.run(["meme", "remove", "plan", run]);
    expect(refused.causeCode, refused.message).toBe("DOMAIN_STATE_UNREADABLE");
    expect(refused.message).toContain(artifact);
    rmSync(studio.home, { recursive: true, force: true });
  });
});

describe("a removal copes with what came before it", () => {
  test("a lost Keep folder does not stop a removal", async () => {
    const keep = new KeepWithoutFolder();
    const studio = skeleton({ keep });
    const { run } = await makeApprovedMeme(studio);
    keep.folderIsLost = true;
    const planned = await planRemove(studio, run);
    const done = await studio.run(planned.yes);
    expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
    rmSync(studio.home, { recursive: true, force: true });
  });

  test("after a cut-off upload the refusal names the command to finish, and then the meme can be removed", async () => {
    const studio = skeleton({ keep: new FakeKeep({ rateLimitPuts: 1 }) });
    const run = await makePicture(studio);
    const promoted = await planPromoteMeme(studio, `art-${run}`);
    await studio.run(promoted.yes);
    const early = await planRemove(studio, run);
    const refused = await studio.run(early.yes);
    expect(refused.causeCode, refused.message).toBe("DOMAIN_RUN_UNRESOLVED");
    expect(refused.message).toContain(
      `It is an earlier artifact promote for art-${run}. To finish it, run that same artifact promote command again. To give up on it, run artifact promote art-${run} --give-up`,
    );
    const finished = await studio.run(promoted.yes);
    expect(finished.causeCode, finished.message).toBe("SUCCESS_COMPLETED");
    const planned = await planRemove(studio, run);
    const done = await studio.run(planned.yes);
    expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
    expect(done.message).toContain("moved to Drive's bin");
    rmSync(studio.home, { recursive: true, force: true });
  });

  test("a drawing whose ending nobody knows refuses, says so, and removes nothing", async () => {
    const studio = skeleton({
      imageStudio: new FakeImageStudio(noClearAnswer),
    });
    await setTestSpendingCap(studio.stateRoot);
    const made = await planMeme(studio);
    await studio.run(made.yes);
    await studio.run(made.yes);
    const planned = await planRemove(studio, made.run);
    const refused = await studio.run(planned.yes);
    expect(refused.causeCode, refused.message).toBe("DOMAIN_RUN_UNRESOLVED");
    expect(refused.message).toContain(
      `To give up on it, run meme make --run ${made.run} --give-up, then run meme remove plan ${made.run}.`,
    );
    rmSync(studio.home, { recursive: true, force: true });
  });

  test("a try in doubt whose picture has since come back is settled at its real cost", async () => {
    const studio = skeleton();
    const run = runKey(await makePicture(studio));
    const catalogue = new Catalogue(join(studio.stateRoot, "catalogue"));
    const found = catalogue.run(run);
    if (found.kind !== "found" || found.value.kind !== "active")
      throw new Error("The Run is not active.");
    const { spending } = found.value;
    if (spending === undefined) throw new Error("The Run has no cost.");
    await catalogue.writeRun({
      ...found.value,
      spending: { ...spending, ending: "in-doubt", settleCost: 70_000 },
    });
    const planned = await planRemove(studio, run.text);
    await studio.run(planned.yes);
    const back = catalogue.run(run);
    if (back.kind !== "found" || back.value.kind !== "left")
      throw new Error("The Run did not shrink.");
    expect(back.value.spending?.ending).toBe("done");
    expect(back.value.spending?.cost).toBe(spending.settleCost ?? 0);
    rmSync(studio.home, { recursive: true, force: true });
  });

  test("a part-written Reaction is in the plan", async () => {
    const privateFolder = testFolder("remove-partial-reaction-");
    const studio = skeleton({ privateFolder });
    const { run } = await makeApprovedMeme(studio);
    await addReaction(studio, run, ["--from", "recipient", "--as", "loved"]);
    const name = `.art-${run}.recipient.json.tmp-1`;
    writeFileSync(join(privateFolder, "reactions", name), "{");
    const { res, yes } = await planRemove(studio, run);
    expect(JSON.stringify(res.data)).toContain(name);
    const done = await studio.run(yes);
    expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
    expect(readdirSync(join(privateFolder, "reactions"))).toEqual([]);
    rmSync(studio.home, { recursive: true, force: true });
    rmSync(privateFolder, { recursive: true, force: true });
  });

  test("a try that appears during the removal is named in the report", async () => {
    const imageStudio = new FakeImageStudio();
    const studio = skeleton({ imageStudio });
    const run = runKey(await makePicture(studio));
    const catalogue = new Catalogue(join(studio.stateRoot, "catalogue"));
    const late = runKey(`${run.text}-try-2`);
    const lateRecord = readFileSync(catalogue.runPath(run), "utf8").replace(
      `"${run.text}"`,
      `"${late.text}"`,
    );
    imageStudio.onRemove = () => {
      writeFileSync(catalogue.runPath(late), lateRecord);
    };
    const planned = await planRemove(studio, run.text);
    const done = await studio.run(planned.yes);
    expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
    expect(done.message).toContain(
      `Run ${late.text} was made after this removal began, so it stays.`,
    );
    rmSync(studio.home, { recursive: true, force: true });
  });

  test("repeating a removal still says OpenAI may hold its own copy", async () => {
    const studio = skeleton();
    const { run } = await makeApprovedMeme(studio);
    const { yes } = await planRemove(studio, run);
    await studio.run(yes);
    const again = await studio.run(yes);
    expect(again.causeCode, again.message).toBe("SUCCESS_UNCHANGED");
    expect(again.message).toContain("OpenAI's own copy");
    const { res } = await planRemove(studio, run);
    expect(res.message).toContain("OpenAI's own copy");
    rmSync(studio.home, { recursive: true, force: true });
  });
});
