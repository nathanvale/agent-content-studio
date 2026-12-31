import { expect, test } from "bun:test";
import { linkSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { sha256Of } from "../src/keep/rules.ts";
import { packSha256Of } from "../src/pack/rules.ts";
import {
  fieldIn,
  listIn,
  makePicture,
  planMeme,
  planPromoteMeme,
  promoteMeme,
  setTestSpendingCap,
} from "./support/meme.ts";
import { jsonIn, planNext, privateFiles } from "./support/pack-next.ts";
import {
  listFor,
  memePack,
  namesIn,
  pickRaincoat,
  privateFolderWith,
  privateLooks,
  privatePicture,
  raincoatArchetype,
  raincoatConcept,
  raincoatPack,
  refusedPlan,
  writePrivateFile,
} from "./support/private-packs.ts";
import { skeleton } from "./support/skeleton.ts";

const packLock = "locked/packs.raincoat-cast@1.json";
const archetypeLock = "locked/archetypes.raincoat-ink@1.json";
const editedPack = memePack("raincoat-cast", {
  characters: {
    raincoat: {
      looksLike: privateLooks,
      meaning: "My edit",
      image: { file: "raincoat.png", sha256: sha256Of(privatePicture) },
    },
  },
});

function recordOf(part: string, reference: string, raw: unknown) {
  return { lockFormat: 1, part, reference, sha256: packSha256Of(raw) };
}

function savePack(folder: string, pack: unknown) {
  writePrivateFile(
    folder,
    "packs",
    "raincoat-cast@1.json",
    JSON.stringify(pack),
  );
}

function saveLockRecord(folder: string, content: string) {
  const parked = writePrivateFile(folder, "packs", "parked", content);
  const target = join(folder, packLock);
  rmSync(target, { force: true });
  renameSync(parked, target);
}

async function studioWithPreview(folder = privateFolderWith()) {
  const studio = skeleton({ privateFolder: folder });
  await setTestSpendingCap(studio.stateRoot);
  const preview = async () => {
    const { run, yes } = await planMeme(studio, raincoatConcept, pickRaincoat);
    const made = await studio.run(yes);
    expect(made.causeCode, made.message).toBe("SUCCESS_COMPLETED");
    return `art-${run}`;
  };
  return { folder, studio, preview, artifact: await preview() };
}

async function lockedStudio() {
  const made = await studioWithPreview();
  const done = await promoteMeme(made.studio, made.artifact);
  expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
  return made;
}

async function stageOf(
  studio: ReturnType<typeof skeleton>,
  artifact: string,
): Promise<unknown> {
  const report = await studio.run(["state", "report"]);
  const found = listIn(report.data, "artifacts").find(
    (each) => fieldIn(each, "artifact") === artifact,
  );
  return fieldIn(found, "stage");
}

test("approving a picture locks the private Pack and Archetype it used, after the Plan said so", async () => {
  const { folder, studio, artifact } = await studioWithPreview();
  const before = privateFiles(folder);
  const { plan, yes } = await planPromoteMeme(studio, artifact);
  expect(plan.message).toContain(
    "Approving locks these private versions as this picture used them, so a later edit needs a next version: raincoat-cast@1, raincoat-ink@1.",
  );
  expect(listIn(plan.data, "privateVersions")).toEqual([
    {
      part: "packs",
      reference: "raincoat-cast@1",
      state: "not-locked",
      edited: false,
    },
    {
      part: "archetypes",
      reference: "raincoat-ink@1",
      state: "not-locked",
      edited: false,
    },
  ]);
  expect(privateFiles(folder)).toEqual(before);
  const done = await studio.run(yes);
  expect(done.message).toContain(
    "Locked as this picture used them: raincoat-cast@1, raincoat-ink@1.",
  );
  expect(jsonIn(folder, packLock)).toEqual(
    recordOf("packs", "raincoat-cast@1", raincoatPack),
  );
  expect(jsonIn(folder, archetypeLock)).toEqual(
    recordOf("archetypes", "raincoat-ink@1", raincoatArchetype),
  );
});

test("a picture from built-in Packs only locks nothing", async () => {
  const folder = privateFolderWith();
  const before = privateFiles(folder);
  const studio = skeleton({ privateFolder: folder });
  const run = await makePicture(studio);
  const { plan, yes } = await planPromoteMeme(studio, `art-${run}`);
  expect(fieldIn(plan.data, "privateVersions")).toBeUndefined();
  expect((await studio.run(yes)).causeCode).toBe("SUCCESS_COMPLETED");
  expect(privateFiles(folder)).toEqual(before);
});

test("an edit to a locked Pack is refused until pack next makes it the next version", async () => {
  const { folder, studio } = await lockedStudio();
  savePack(folder, editedPack);
  const refused = await refusedPlan(folder);
  expect(refused.causeCode).toBe("DOMAIN_PACK_UNREADABLE");
  expect(refused.message).toContain(
    "Private Pack raincoat-cast@1 was edited after a final meme used it, and a used version never changes. To keep the edit, run pack next plan raincoat-cast@1",
  );
  const before = privateFiles(folder);
  const next = await (await planNext(folder, undefined, studio)).sayYes();
  expect(next.causeCode, next.message).toBe("SUCCESS_COMPLETED");
  expect(privateFiles(folder)).toMatchObject(before);
  expect(jsonIn(folder, "packs/raincoat-cast@2.json")).toEqual({
    ...editedPack,
    version: 2,
  });
  await planMeme(studio, raincoatConcept, pickRaincoat);
  expect(namesIn((await listFor(folder)).data, "broken")).toEqual([]);
});

test("spacing alone is not an edit to a locked Pack", async () => {
  const { folder, studio } = await lockedStudio();
  writePrivateFile(
    folder,
    "packs",
    "raincoat-cast@1.json",
    JSON.stringify(raincoatPack, null, 4),
  );
  await planMeme(studio, raincoatConcept, pickRaincoat);
});

test("an edit to a locked Archetype is refused, and the next version it names works beside it", async () => {
  const { folder, studio } = await lockedStudio();
  const edited = { ...raincoatArchetype, about: "My edit" };
  const save = (name: string, value: unknown) =>
    writePrivateFile(folder, "archetypes", name, JSON.stringify(value));
  save("raincoat-ink@1.json", edited);
  const refused = await refusedPlan(folder);
  expect(refused.message).toContain(
    "save a copy beside it as raincoat-ink@2.json, with version 2 in it",
  );
  save("raincoat-ink@2.json", { ...edited, version: 2 });
  await planMeme(studio, raincoatConcept, pickRaincoat);
});

test("an edit between the promote Plan and the yes stays, and the lock keeps what the picture used", async () => {
  const { folder, studio, artifact } = await studioWithPreview();
  const { yes } = await planPromoteMeme(studio, artifact);
  savePack(folder, editedPack);
  const done = await studio.run(yes);
  expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
  expect(done.message).toContain(
    "raincoat-cast@1 in your private folder has been edited since. The edit is untouched, and it will not be used until it is a new version: run pack next plan raincoat-cast@1",
  );
  expect(jsonIn(folder, "packs/raincoat-cast@1.json")).toEqual(editedPack);
  expect(jsonIn(folder, packLock)).toEqual(
    recordOf("packs", "raincoat-cast@1", raincoatPack),
  );
});

test("a picture that used other wording than the lock still becomes final, keeps its own fingerprint, and says they differ", async () => {
  const { folder, studio, preview, artifact } = await studioWithPreview();
  savePack(folder, editedPack);
  const second = await preview();
  await promoteMeme(studio, second);
  const lock = privateFiles(folder)[packLock];
  const { plan, yes } = await planPromoteMeme(studio, artifact);
  const done = await studio.run(yes);
  expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
  for (const { message } of [plan, done])
    expect(message).toContain(
      "Already locked to other wording than this picture used: raincoat-cast@1. The picture still becomes final, and its Provenance keeps its own fingerprint.",
    );
  expect(done.message).toContain(
    "Locked as this picture used them: raincoat-ink@1.",
  );
  expect(privateFiles(folder)[packLock]).toBe(lock);
  expect(jsonIn(folder, packLock)).toEqual(
    recordOf("packs", "raincoat-cast@1", editedPack),
  );
  const provenance = fieldIn(plan.data, "provenance");
  expect(listIn(fieldIn(provenance, "settings"), "packs")).toContainEqual({
    reference: "raincoat-cast@1",
    sha256: packSha256Of(raincoatPack),
    private: true,
  });
});

test("a stop between the lock and the final picture is finished by the same yes, with one lock and no word of a difference", async () => {
  const { folder, studio, artifact } = await studioWithPreview();
  const { yes } = await planPromoteMeme(studio, artifact);
  const { keep } = studio.fakes;
  const put = keep.put.bind(keep);
  keep.put = () => Promise.reject(new Error("made-up stop"));
  const stopped = await studio.run(yes);
  expect(stopped.causeCode).toMatch(/^DOMAIN_CHANGE_/);
  expect(await stageOf(studio, artifact)).toBe("preview");
  const locked = privateFiles(folder);
  expect(Object.keys(locked)).toContain(packLock);
  keep.put = put;
  const done = await studio.run(yes);
  expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
  expect(done.message).not.toContain("other wording");
  expect(privateFiles(folder)).toEqual(locked);
  expect(keep.puts).toHaveLength(1);
});

test("a lock record that cannot be saved stops the picture before any copy is kept", async () => {
  const { folder, studio, artifact } = await studioWithPreview();
  const { yes } = await planPromoteMeme(studio, artifact);
  const inTheWay = writePrivateFile(folder, "packs", "parked", "not a folder");
  renameSync(inTheWay, join(folder, "locked"));
  const stopped = await studio.run(yes);
  expect(stopped.causeCode).not.toBe("SUCCESS_COMPLETED");
  expect(JSON.stringify(stopped)).not.toContain(folder);
  expect(await stageOf(studio, artifact)).toBe("preview");
  expect(studio.fakes.keep.puts).toEqual([]);
});

test.each([
  ["torn", "{ torn"],
  [
    "for another version",
    JSON.stringify(recordOf("packs", "raincoat-cast@2", raincoatPack)),
  ],
  [
    "with a field it should not have",
    JSON.stringify({
      ...recordOf("packs", "raincoat-cast@1", raincoatPack),
      more: 1,
    }),
  ],
])(
  "a lock record that is %s refuses that Pack and any picture that used it, with a repair",
  async (_, content) => {
    const { folder, studio, preview, artifact } = await studioWithPreview();
    const second = await preview();
    const { yes } = await planPromoteMeme(studio, second);
    await promoteMeme(studio, artifact);
    saveLockRecord(folder, content);
    const before = privateFiles(folder);
    const refusals = [
      await refusedPlan(folder),
      await studio.run(["artifact", "promote", "plan", second]),
      await studio.run(yes),
    ];
    for (const refused of refusals) {
      expect(refused.causeCode).toBe("DOMAIN_PACK_UNREADABLE");
      expect(refused.message).toContain(
        `The lock record of private Pack raincoat-cast@1 is damaged or cannot be read. Restore ${packLock} in the private folder`,
      );
      expect(refused.message).not.toContain(folder);
    }
    expect(await stageOf(studio, second)).toBe("preview");
    expect(studio.fakes.keep.puts).toHaveLength(1);
    expect(privateFiles(folder)).toEqual(before);
  },
);

test("a lock record iCloud has not downloaded is never taken as no lock", async () => {
  const { folder } = await lockedStudio();
  renameSync(
    join(folder, packLock),
    join(folder, "locked", ".packs.raincoat-cast@1.json.icloud"),
  );
  expect((await refusedPlan(folder)).message).toContain(
    "let iCloud download it",
  );
});

test("a lock record whose writer was killed before it tidied up says which leftover to remove, and works again after that", async () => {
  const { folder, studio } = await lockedStudio();
  const leftover = "locked/.packs.raincoat-cast@1.json.tmp-1-made-up";
  linkSync(join(folder, packLock), join(folder, leftover));
  expect((await refusedPlan(folder)).message).toContain(
    `the record is whole. Remove only its hidden leftover, ${leftover}, from the private folder`,
  );
  rmSync(join(folder, leftover));
  await planMeme(studio, raincoatConcept, pickRaincoat);
});

test("an older picture is not told to version an edit that already has a newer version", async () => {
  const { folder, studio, preview, artifact } = await studioWithPreview();
  await promoteMeme(studio, artifact);
  const older = await preview();
  savePack(folder, editedPack);
  await (await planNext(folder, undefined, studio)).sayYes();
  const { plan } = await planPromoteMeme(studio, older);
  expect(plan.message).not.toContain("has been edited since");
});

test.each([
  [
    "is missing",
    (folder: string) => ({ status: "set", path: `${folder}/gone` }) as const,
    "The private folder is missing",
  ],
  [
    "is no longer set",
    () => ({ status: "not-set", where: "settings.json" }) as const,
    "No private folder is set",
  ],
])(
  "a private folder that %s stops the picture and leaves the Preview",
  async (_, setting, cause) => {
    const folder = privateFolderWith();
    let isGone = false;
    const studio = skeleton({
      privateFolder: () =>
        isGone ? setting(folder) : { status: "set", path: folder },
    });
    await setTestSpendingCap(studio.stateRoot);
    const { run, yes } = await planMeme(studio, raincoatConcept, pickRaincoat);
    await studio.run(yes);
    const promote = await planPromoteMeme(studio, `art-${run}`);
    isGone = true;
    for (const command of [
      ["artifact", "promote", "plan", `art-${run}`],
      promote.yes,
    ]) {
      const refused = await studio.run(command);
      expect(refused.causeCode).toBe("DOMAIN_PACK_UNREADABLE");
      expect(refused.message).toContain(cause);
      expect(refused.message).toContain("the Preview is as it was");
    }
    expect(await stageOf(studio, `art-${run}`)).toBe("preview");
    expect(studio.fakes.keep.puts).toEqual([]);
  },
);

test("pack next never reuses the number of a locked version whose file is gone", async () => {
  const { folder, studio } = await lockedStudio();
  await (await planNext(folder, undefined, studio)).sayYes();
  const { run, yes } = await planMeme(studio, raincoatConcept, pickRaincoat);
  await studio.run(yes);
  await promoteMeme(studio, `art-${run}`);
  const { planned } = await planNext(folder, undefined, studio);
  expect(planned.message).toContain(
    "raincoat-cast@2 is locked, because a final picture used it, so before you edit it make the version after it: pack next plan raincoat-cast@2",
  );
  rmSync(join(folder, "packs", "raincoat-cast@2.json"));
  rmSync(join(folder, "archetypes", "raincoat-ink@2.json"));
  await (await planNext(folder, undefined, studio)).sayYes();
  expect(jsonIn(folder, "archetypes/raincoat-ink@3.json")).toMatchObject({
    packs: ["ink-style@1", "raincoat-cast@3"],
  });
});

test("removing the meme does not unlock what it used", async () => {
  const { folder, studio, artifact } = await lockedStudio();
  const run = artifact.slice("art-".length);
  const planned = await studio.run(["meme", "remove", "plan", run]);
  const before = privateFiles(folder);
  const removed = await studio.run(
    listIn(planned.data, "yesCommand").map(String),
  );
  expect(removed.causeCode, removed.message).toBe("SUCCESS_COMPLETED");
  expect(privateFiles(folder)).toEqual(before);
});
