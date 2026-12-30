import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { RunKey } from "../src/artifact/rules.ts";
import { Catalogue } from "../src/catalogue/catalogue.ts";
import { FakeImageStudio } from "./support/fakes/image-studio.ts";
import { FakeKeep } from "./support/fakes/keep.ts";
import {
  addUnfinishedCopy,
  makeApprovedMeme,
  planRemove,
  scanTreeForMarkers,
} from "./support/meme-remove.ts";
import {
  fieldIn,
  listIn,
  madeUpConcept,
  makePicture,
  planMeme,
  textIn,
} from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";

const trouble = { cause: "Made-up trouble", repair: "Wait a minute." };

function makeStudio() {
  const keep = new FakeKeep();
  const imageStudio = new FakeImageStudio();
  const studio = skeleton({ keep, imageStudio });
  const catalogue = new Catalogue(join(studio.stateRoot, "catalogue"));
  return { keep, imageStudio, studio, catalogue };
}

type Given = ReturnType<typeof makeStudio>;

async function runExpecting(
  { studio }: Given,
  argv: readonly string[],
  causeCode: string,
) {
  const result = await studio.run(argv);
  expect(result.causeCode, result.message).toBe(causeCode);
  return result;
}

async function addTry(given: Given, run: string): Promise<string> {
  const planned = await planMeme(given.studio, madeUpConcept, [
    "--try-again",
    run,
  ]);
  await runExpecting(given, planned.yes, "SUCCESS_COMPLETED");
  return planned.run;
}

function runKind({ catalogue }: Given, text: string): string {
  const run = RunKey.parse(text);
  if (!run.ok) throw new Error(run.cause);
  const found = catalogue.run(run.value);
  return found.kind === "found" ? found.value.kind : found.kind;
}

describe("a half-done removal can always be finished", () => {
  test("a yes for a new try made before the removal is refused while the meme is being removed, and after", async () => {
    const given = makeStudio();
    const { run } = await makeApprovedMeme(given.studio);
    const later = await planMeme(given.studio, madeUpConcept, [
      "--try-again",
      run,
    ]);
    const removal = await planRemove(given.studio, run);
    given.keep.binRefusal = trouble;
    await given.studio.run(removal.yes);
    const sent = given.imageStudio.sent.length;
    const during = await runExpecting(given, later.yes, "DOMAIN_RUN_USED");
    expect(during.message).toContain(removal.yes.join(" "));
    given.keep.binRefusal = null;
    await runExpecting(given, removal.yes, "SUCCESS_COMPLETED");
    const after = await runExpecting(given, later.yes, "DOMAIN_RUN_USED");
    expect(after.message).toContain("was removed");
    expect(given.imageStudio.sent).toHaveLength(sent);
    rmSync(given.studio.home, { recursive: true, force: true });
  });

  test("a try that appeared after the removal began is left alone, named, and does not block it", async () => {
    const given = makeStudio();
    const { run } = await makeApprovedMeme(given.studio);
    const removal = await planRemove(given.studio, run);
    given.keep.binRefusal = trouble;
    await given.studio.run(removal.yes);
    given.keep.binRefusal = null;
    const first = RunKey.parse(run);
    const second = RunKey.parse(`${run}-try-2`);
    if (!first.ok || !second.ok) throw new Error("Expected Run keys");
    const found = given.catalogue.run(first.value);
    if (found.kind !== "found" || found.value.kind !== "active")
      throw new Error("Expected an active Run");
    await given.catalogue.writeRun({
      kind: "active",
      run: second.value,
      requestSha256: "c".repeat(64),
      askedBy: found.value.askedBy,
      imageStudio: found.value.imageStudio,
    });
    const again = await planRemove(given.studio, run);
    expect(again.yes).toEqual(removal.yes);
    const done = await runExpecting(given, removal.yes, "SUCCESS_COMPLETED");
    expect(done.message).toContain(second.value.text);
    expect(runKind(given, run)).toBe("left");
    expect(runKind(given, second.value.text)).toBe("active");
    rmSync(given.studio.home, { recursive: true, force: true });
  });

  test("two tries half removed one at a time each finish with their own command, second first", async () => {
    const given = makeStudio();
    const first = await makePicture(given.studio);
    const second = await addTry(given, first);
    const removals = [
      await planRemove(given.studio, first, true),
      await planRemove(given.studio, second, true),
    ];
    const runs = join(given.catalogue.root, "runs");
    given.imageStudio.onRemove = () => {
      chmodSync(runs, 0o500);
    };
    for (const { yes } of removals) {
      await given.studio.run(yes);
      chmodSync(runs, 0o700);
    }
    given.imageStudio.onRemove = undefined;
    const whole = await runExpecting(
      given,
      ["meme", "remove", "plan", first],
      "DOMAIN_RUN_USED",
    );
    expect(whole.message).toContain("Finish it first with");
    for (const { yes } of removals.toReversed())
      await runExpecting(given, yes, "SUCCESS_COMPLETED");
    rmSync(given.studio.home, { recursive: true, force: true });
  });

  test("an unfinished Drive copy is remembered when its picture has already left", async () => {
    const given = makeStudio();
    const { catalogue, keep, studio } = given;
    const run = RunKey.parse(await makePicture(studio));
    if (!run.ok) throw new Error(run.cause);
    const contentHash = await addUnfinishedCopy(catalogue, keep, run.value);
    const removal = await planRemove(studio, run.value.text);
    const concepts = join(catalogue.root, "concepts");
    chmodSync(concepts, 0o500);
    await studio.run(removal.yes);
    chmodSync(concepts, 0o700);
    const done = await runExpecting(given, removal.yes, "SUCCESS_COMPLETED");
    expect(done.message).not.toContain("could not be looked for");
    expect(existsSync(catalogue.keepPlacePath(contentHash))).toBe(false);
    expect(scanTreeForMarkers([studio.stateRoot], [contentHash])).toEqual([]);
    rmSync(studio.home, { recursive: true, force: true });
  });
});

describe("a removal says only what happened", () => {
  test("a step that was refused is never listed as completed", async () => {
    const given = makeStudio();
    const { run } = await makeApprovedMeme(given.studio);
    const removal = await planRemove(given.studio, run);
    given.keep.binRefusal = trouble;
    const stopped = await given.studio.run(removal.yes);
    expect(stopped.causeCode).toBe("DOMAIN_CHANGE_UNCONFIRMED");
    expect(stopped.effects.completed).toEqual(["remove.2-mark"]);
    expect(stopped.effects.uncertain).toEqual(["remove.3-keep"]);
    rmSync(given.studio.home, { recursive: true, force: true });
  });

  test("a part-written Run record leaves with the meme, and one that cannot leave stops the removal by name", async () => {
    const given = makeStudio();
    const { run } = await makeApprovedMeme(given.studio);
    const runs = join(given.catalogue.root, "runs");
    const partial = join(runs, `.${run}.json.tmp-1`);
    mkdirSync(partial);
    const removal = await planRemoveRefused(given, run);
    expect(removal.message).toContain(partial);
    rmSync(partial, { recursive: true });
    writeFileSync(partial, "made-up private words");
    const planned = await planRemove(given.studio, run);
    expect(JSON.stringify(planned.res.data)).toContain(partial);
    given.imageStudio.onRemove = () => {
      rmSync(partial);
      mkdirSync(partial);
    };
    const stopped = await given.studio.run(planned.yes);
    expect(stopped.outcome).not.toBe("success");
    expect(stopped.message).toContain(partial);
    expect(runKind(given, run)).toBe("active");
    given.imageStudio.onRemove = undefined;
    rmSync(partial, { recursive: true });
    writeFileSync(partial, "made-up private words");
    await runExpecting(given, planned.yes, "SUCCESS_COMPLETED");
    expect(existsSync(partial)).toBe(false);
    rmSync(given.studio.home, { recursive: true, force: true });
  });
});

describe("a removal keeps its marker and its neighbours", () => {
  test("the try that holds the marker is shrunk last, so a stop before it can still be finished", async () => {
    const given = makeStudio();
    const first = await makePicture(given.studio);
    const second = await addTry(given, first);
    const removal = await planRemove(given.studio, first);
    const partial = join(given.catalogue.root, "runs", `.${first}.json.tmp-1`);
    given.imageStudio.onRemove = () => {
      mkdirSync(partial, { recursive: true });
    };
    const stopped = await given.studio.run(removal.yes);
    expect(stopped.outcome, stopped.message).not.toBe("success");
    expect(runKind(given, first)).toBe("active");
    expect(runKind(given, second)).toBe("active");
    given.imageStudio.onRemove = undefined;
    rmSync(partial, { recursive: true });
    const again = await planRemove(given.studio, first);
    expect(again.yes).toEqual(removal.yes);
    await runExpecting(given, removal.yes, "SUCCESS_COMPLETED");
    rmSync(given.studio.home, { recursive: true, force: true });
  });

  test("a part-written file of another try, whose name starts the same, stays", async () => {
    const given = makeStudio();
    const first = await makePicture(given.studio);
    const second = await addTry(given, first);
    const { root } = given.catalogue;
    const others = [
      join(root, "runs", `.${second}.json.tmp-1`),
      join(root, "artifacts", `.art-${second}.json.tmp-1`),
      join(root, "concepts", `.art-${second}.json.tmp-1`),
    ];
    for (const path of others) writeFileSync(path, "made-up words");
    const removal = await planRemove(given.studio, first, true);
    await runExpecting(given, removal.yes, "SUCCESS_COMPLETED");
    for (const path of others) expect(existsSync(path)).toBe(true);
    rmSync(given.studio.home, { recursive: true, force: true });
  });

  test("what stays is listed with its path, and no file is both removed and left", async () => {
    const given = makeStudio();
    const { run } = await makeApprovedMeme(given.studio);
    const removal = await planRemove(given.studio, run);
    const done = await runExpecting(given, removal.yes, "SUCCESS_COMPLETED");
    const record = join(given.catalogue.root, "runs", `${run}.json`);
    const again = await runExpecting(given, removal.yes, "SUCCESS_UNCHANGED");
    for (const { data, message } of [done, again]) {
      expect(listIn(data, "left").map((item) => textIn(item, "path"))).toEqual([
        record,
      ]);
      expect(message.split("Left: ")[1]).toContain(record);
      expect(
        listIn(data, "removed").map((item) => fieldIn(item, "path")),
      ).not.toContain(record);
    }
    rmSync(given.studio.home, { recursive: true, force: true });
  });
});

function planRemoveRefused(given: Given, run: string) {
  return runExpecting(
    given,
    ["meme", "remove", "plan", run],
    "DOMAIN_STATE_UNREADABLE",
  );
}
