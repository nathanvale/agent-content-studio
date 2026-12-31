import { expect, test } from "bun:test";
import { chmodSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { unchangedEffects } from "agent-cli-kernel";
import {
  fieldIn,
  listIn,
  planMeme,
  setTestSpendingCap,
  stringListIn,
} from "./support/meme.ts";
import {
  jsonIn,
  leaveCutShort,
  planNext,
  privateFiles,
} from "./support/pack-next.ts";
import {
  memePack,
  pickRaincoat,
  privateFolderWith,
  raincoatArchetype,
  raincoatConcept,
  raincoatPack,
  writePrivateFile,
} from "./support/private-packs.ts";
import { skeleton } from "./support/skeleton.ts";

const nextPack = "packs/raincoat-cast@2.json";
const nextArchetype = "archetypes/raincoat-ink@2.json";

function namesOf(folder: string): readonly string[] {
  return Object.keys(privateFiles(folder));
}

test("the Plan names every new file and changes nothing", async () => {
  const folder = privateFolderWith();
  const before = privateFiles(folder);
  const { planned } = await planNext(folder);
  expect(planned.causeCode).toBe("SUCCESS_UNCHANGED");
  expect(planned.effects).toEqual(unchangedEffects);
  expect(planned.message).toContain(
    "Pack raincoat-cast@2 beside raincoat-cast@1; Archetype raincoat-ink@2 beside raincoat-ink@1",
  );
  expect(listIn(planned.data, "newFiles")).toEqual([
    {
      part: "packs",
      from: "raincoat-cast@1.json",
      writes: "raincoat-cast@2.json",
    },
    {
      part: "archetypes",
      from: "raincoat-ink@1.json",
      writes: "raincoat-ink@2.json",
    },
  ]);
  expect(privateFiles(folder)).toEqual(before);
});

test("a yes writes the next versions beside the first ones, and a meme then uses them", async () => {
  const folder = privateFolderWith();
  const before = privateFiles(folder);
  const { studio, sayYes } = await planNext(folder);
  const done = await sayYes();
  expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
  const after = privateFiles(folder);
  expect(after).toMatchObject(before);
  expect(Object.keys(after)).toHaveLength(Object.keys(before).length + 2);
  expect(jsonIn(folder, nextPack)).toEqual({ ...raincoatPack, version: 2 });
  expect(jsonIn(folder, nextArchetype)).toEqual({
    ...raincoatArchetype,
    version: 2,
    packs: ["ink-style@1", "raincoat-cast@2"],
  });
  const { plan } = await planMeme(studio, raincoatConcept, pickRaincoat);
  expect(
    listIn(plan.data, "packs").map((pack) => fieldIn(pack, "reference")),
  ).toContain("raincoat-cast@2");
});

test("only the version of an Archetype in use gets a next one, and one that cannot be read is named", async () => {
  const folder = privateFolderWith(undefined, {
    "raincoat-ink@1.json": raincoatArchetype,
    "raincoat-ink@4.json": { ...raincoatArchetype, version: 4 },
    "left-ink@1.json": { ...raincoatArchetype, name: "left-ink" },
    "left-ink@2.json": {
      ...raincoatArchetype,
      name: "left-ink",
      version: 2,
      packs: ["ink-style@1"],
    },
  });
  writePrivateFile(folder, "archetypes", "torn@1.json", "{ torn");
  const { planned, sayYes } = await planNext(folder);
  expect(fieldIn(planned.data, "notChecked")).toEqual(["torn@1.json"]);
  const before = namesOf(folder);
  await sayYes();
  expect(namesOf(folder).filter((name) => !before.includes(name))).toEqual([
    "archetypes/raincoat-ink@5.json",
    nextPack,
  ]);
});

test("a yes for an earlier Plan is refused once the Pack is edited, and the edit stays", async () => {
  const folder = privateFolderWith();
  const { sayYes } = await planNext(folder);
  writePrivateFile(
    folder,
    "packs",
    "raincoat-cast@1.json",
    JSON.stringify(memePack("raincoat-cast", { props: {} })),
  );
  const before = privateFiles(folder);
  const refused = await sayYes();
  expect(refused.causeCode).toBe("DOMAIN_YES_MISMATCH");
  expect(refused.effects).toEqual(unchangedEffects);
  expect(privateFiles(folder)).toEqual(before);
});

test.each(["packs", "archetypes"] as const)(
  "a run stopped because %s cannot be written keeps every file, never shows the folder, and a new Plan finishes it",
  async (closed) => {
    const folder = privateFolderWith();
    const before = privateFiles(folder);
    const studio = skeleton({ privateFolder: folder });
    const { sayYes } = await planNext(folder, undefined, studio);
    chmodSync(join(folder, closed), 0o500);
    const stopped = await sayYes();
    chmodSync(join(folder, closed), 0o700);
    expect(stopped.causeCode).toMatch(/^DOMAIN_CHANGE_(UNCONFIRMED|PARTIAL)$/);
    expect(stopped.message).toContain("could not be saved (EACCES)");
    expect(JSON.stringify(stopped)).not.toContain(folder);
    expect(privateFiles(folder)).toMatchObject(before);
    const done = await (await planNext(folder, undefined, studio)).sayYes();
    expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
    expect(namesOf(folder)).toEqual(
      [...Object.keys(before), nextPack, nextArchetype].toSorted(),
    );
    const report = await studio.run(["state", "report"]);
    expect(JSON.stringify(report.data)).not.toContain('"unresolved":[{');
  },
);

test("a kill between the two names of a new file leaves that number behind, and the next one is used", async () => {
  const folder = privateFolderWith();
  leaveCutShort(folder, "packs", "raincoat-cast@2.json", "{}");
  leaveCutShort(folder, "archetypes", "raincoat-ink@2.json", "{}");
  const before = privateFiles(folder);
  const done = await (await planNext(folder)).sayYes();
  expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
  expect(privateFiles(folder)).toMatchObject(before);
  expect(jsonIn(folder, "archetypes/raincoat-ink@3.json")).toMatchObject({
    packs: ["ink-style@1", "raincoat-cast@3"],
  });
});

const editedPack = JSON.stringify(memePack("raincoat-cast", { props: {} }));

async function yesWhileEdited(
  folder: string,
  edit: (save: () => void) => void,
) {
  const { planned } = await planNext(folder);
  let looks = 0;
  const studio = skeleton({
    privateFolder: () => {
      looks += 1;
      if (looks === 2)
        edit(() => {
          writePrivateFile(folder, "packs", "raincoat-cast@1.json", editedPack);
        });
      return { status: "set", path: folder };
    },
  });
  return studio.run(stringListIn(planned.data, "yesCommand"));
}

test("an edit saved while the yes waits for its lock makes the yes stale, and nothing is written", async () => {
  const folder = privateFolderWith();
  const before = privateFiles(folder);
  const refused = await yesWhileEdited(folder, (save) => {
    save();
  });
  expect(refused.causeCode).toBe("DOMAIN_YES_MISMATCH");
  expect(refused.effects).toEqual(unchangedEffects);
  expect(privateFiles(folder)).toEqual({
    ...before,
    "packs/raincoat-cast@1.json": editedPack,
  });
});

test("an edit saved while the new versions are written stays where it is, and the answer names it", async () => {
  const folder = privateFolderWith();
  const done = await yesWhileEdited(folder, queueMicrotask);
  expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
  expect(fieldIn(done.data, "editedMeanwhile")).toEqual([
    "packs/raincoat-cast@1.json",
  ]);
  expect(done.message).toContain(
    "Changed or gone since your yes, and not in the new version: packs/raincoat-cast@1.json",
  );
  expect(privateFiles(folder)["packs/raincoat-cast@1.json"]).toBe(editedPack);
  expect(jsonIn(folder, nextPack)).toEqual({ ...raincoatPack, version: 2 });
});

test("once the next version is there, the same Plan writes nothing more, even after it is edited", async () => {
  const folder = privateFolderWith();
  await (await planNext(folder)).sayYes();
  writePrivateFile(
    folder,
    "packs",
    "raincoat-cast@2.json",
    JSON.stringify(memePack("raincoat-cast", { props: {} }, 2)),
  );
  const before = privateFiles(folder);
  const again = await planNext(folder);
  expect(again.planned.message).toContain(
    "Pack raincoat-cast@2 is already there and stays as it is, and no Archetype in use names raincoat-cast@1",
  );
  expect((await again.sayYes()).causeCode).toBe("SUCCESS_UNCHANGED");
  expect(privateFiles(folder)).toEqual(before);
});

test("a next version the person made by hand is kept, and the Archetype gets a version that names it", async () => {
  const folder = privateFolderWith({
    "raincoat-cast@1.json": raincoatPack,
    "raincoat-cast@5.json": memePack("raincoat-cast", { props: {} }, 5),
  });
  const before = privateFiles(folder);
  const done = await (await planNext(folder)).sayYes();
  expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
  expect(privateFiles(folder)).toMatchObject(before);
  expect(jsonIn(folder, nextArchetype)).toMatchObject({
    packs: ["ink-style@1", "raincoat-cast@5"],
  });
  expect(namesOf(folder)).not.toContain(nextPack);
});

test("the Plan warns about a meme Run with no saved picture, and stops once it has one", async () => {
  const folder = privateFolderWith();
  const studio = skeleton({ privateFolder: folder });
  const { imageStudio } = studio.fakes;
  await setTestSpendingCap(studio.stateRoot);
  const { run, yes } = await planMeme(studio, raincoatConcept, pickRaincoat);
  const realDraw = imageStudio.draw.bind(imageStudio);
  imageStudio.draw = () => Promise.reject(new Error("made-up crash"));
  await studio.run(yes);
  imageStudio.draw = realDraw;
  const warned = await planNext(folder, undefined, studio);
  expect(warned.planned.message).toContain(
    `these meme Runs have no saved picture yet: ${run}.`,
  );
  expect(fieldIn(warned.planned.data, "unfinishedRuns")).toEqual([run]);
  expect((await studio.run(yes)).causeCode).toBe("SUCCESS_COMPLETED");
  const quiet = await planNext(folder, undefined, studio);
  expect(quiet.planned.message).not.toContain("no saved picture");
});

test("an Archetype that is gone since the Plan makes the yes stale", async () => {
  const folder = privateFolderWith();
  const { sayYes } = await planNext(folder);
  unlinkSync(join(folder, "archetypes", "raincoat-ink@1.json"));
  expect((await sayYes()).causeCode).toBe("DOMAIN_YES_MISMATCH");
  expect(namesOf(folder)).toEqual([
    "packs/raincoat-cast@1.json",
    "packs/raincoat.png",
  ]);
});
