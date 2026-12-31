import { expect, test } from "bun:test";
import { chmodSync } from "node:fs";
import { rmSync } from "node:fs";
import { join } from "node:path";
import {
  parseArchetypeRecord,
  parsePackRecord,
} from "../src/catalogue/version-record.ts";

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
  namesIn,
  pickRaincoat,
  privateFolderWith,
  raincoatArchetype,
  raincoatConcept,
  raincoatPack,
  refusedPlan,
  writePrivateFile,
} from "./support/private-packs.ts";
import { makePreview, skeleton } from "./support/skeleton.ts";

import {
  packLock,
  archetypeLock,
  editedPack,
  recordOf,
  savePack,
  studioWithPreview,
  lockedStudio,
  stageOf,
} from "./support/version-lock.ts";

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

test("a plain picture does not lock a private Archetype that shares the plain name and is refused", async () => {
  const folder = privateFolderWith(undefined, {
    "meme-image@1.json": { ...raincoatArchetype, name: "meme-image" },
  });
  const studio = skeleton({ privateFolder: folder });
  await setTestSpendingCap(studio.stateRoot);
  const run = await makePicture(studio);
  const before = privateFiles(folder);
  const done = await promoteMeme(studio, `art-${run}`);
  expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
  expect(done.message).not.toContain("Locked");
  expect(privateFiles(folder)).toEqual(before);
});

test("an audio approval that stops at the Studio does not list a lock as still to do", async () => {
  const studio = skeleton();
  const key = await makePreview(studio, "run-audio");
  chmodSync(join(studio.stateRoot, "catalogue", "jobs"), 0o500);
  const stopped = await studio.run(["artifact", "promote", key]);
  chmodSync(join(studio.stateRoot, "catalogue", "jobs"), 0o700);
  expect(stopped.causeCode).not.toBe("SUCCESS_COMPLETED");
  expect(stopped.effects).toMatchObject({
    remaining: ["keep.copy", "record.final"],
  });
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

const editedArchetype = { ...raincoatArchetype, about: "My edit" };

test.each([
  {
    noun: "Pack",
    part: "packs",
    reference: "raincoat-cast@1",
    edited: editedPack,
    stopped: "already sent",
    sentAgain: 0,
  },
  {
    noun: "Archetype",
    part: "archetypes",
    reference: "raincoat-ink@1",
    edited: editedArchetype,
    stopped: "already sent",
    sentAgain: 0,
  },
  {
    noun: "Pack",
    part: "packs",
    reference: "raincoat-cast@1",
    edited: editedPack,
    stopped: "approved but never sent",
    sentAgain: 1,
  },
] as const)(
  "after its $noun was locked to other wording, a picture $stopped is still made by its own yes",
  async ({ part, reference, edited, stopped, sentAgain }) => {
    const { folder, studio, artifact } = await studioWithPreview();
    writePrivateFile(folder, part, `${reference}.json`, JSON.stringify(edited));
    const { run, yes } = await planMeme(studio, raincoatConcept, pickRaincoat);
    const { imageStudio } = studio.fakes;
    const draw = imageStudio.draw.bind(imageStudio);
    imageStudio.draw = async (...request) => {
      if (stopped === "already sent") await draw(...request);
      throw new Error("made-up stop");
    };
    expect((await studio.run(yes)).causeCode).not.toBe("SUCCESS_COMPLETED");
    imageStudio.draw = draw;
    const sent = imageStudio.sent.length;
    await promoteMeme(studio, artifact);
    expect((await refusedPlan(folder)).message).toContain("was edited after");
    const saved = await studio.run(yes);
    expect(saved.causeCode, saved.message).toBe("SUCCESS_COMPLETED");
    expect(imageStudio.sent).toHaveLength(sent + sentAgain);
    const done = await promoteMeme(studio, `art-${run}`);
    expect(done.message).toContain(
      `Already locked to other wording than this picture used: ${reference}`,
    );
  },
);

test("a yes that sent nothing yet is refused once its Pack was locked to other wording", async () => {
  const { folder, studio, artifact } = await studioWithPreview();
  savePack(folder, editedPack);
  const { yes } = await planMeme(studio, raincoatConcept, pickRaincoat);
  const sent = studio.fakes.imageStudio.sent.length;
  await promoteMeme(studio, artifact);
  const refused = await studio.run(yes);
  expect(refused.causeCode).toBe("DOMAIN_PACK_UNREADABLE");
  expect(refused.message).toContain("was edited after a final meme used it");
  expect(studio.fakes.imageStudio.sent).toHaveLength(sent);
});

test("the yes for a meme does not depend on which of its Packs are private", async () => {
  const studio = skeleton({ privateFolder: privateFolderWith() });
  await setTestSpendingCap(studio.stateRoot);
  const { yes } = await planMeme(studio, raincoatConcept, pickRaincoat);
  const { imageStudio } = studio.fakes;
  const draw = imageStudio.draw.bind(imageStudio);
  let planText = "";
  imageStudio.draw = (...request) => {
    planText = JSON.stringify(request);
    return draw(...request);
  };
  await studio.run(yes);
  expect(planText).toContain("raincoat-cast@1");
  expect(planText).not.toContain("private");
});

test("an edit to an older Pack that another Archetype still uses is told, though a newer one exists", async () => {
  const folder = privateFolderWith(
    {
      "raincoat-cast@1.json": raincoatPack,
      "raincoat-cast@2.json": { ...raincoatPack, version: 2 },
    },
    {
      "raincoat-ink@1.json": raincoatArchetype,
      "newer-ink@1.json": {
        ...raincoatArchetype,
        name: "newer-ink",
        packs: ["ink-style@1", "raincoat-cast@2"],
      },
    },
  );
  const { studio, artifact } = await studioWithPreview(folder);
  const { yes } = await planPromoteMeme(studio, artifact);
  savePack(folder, editedPack);
  expect((await studio.run(yes)).message).toContain(
    "raincoat-cast@1 in your private folder has been edited since",
  );
});

test.each([
  [parsePackRecord, { reference: "raincoat-cast@1", sha256: null }, "private"],
  [parseArchetypeRecord, { name: "raincoat-ink", version: 1 }, "privateSha256"],
])(
  "a saved record whose private mark makes no sense is refused, and one with none is read as before",
  (parse, record, mark) => {
    expect<unknown>(parse(record)).toEqual(record);
    for (const wrong of [false, "yes", null, 1])
      expect(parse({ ...record, [mark]: wrong })).toBeUndefined();
  },
);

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

test.each([
  [
    parsePackRecord,
    { reference: "raincoat-cast@1", sha256: null },
    { private: true },
  ],
  [
    parseArchetypeRecord,
    { name: "raincoat-ink", version: null },
    { privateSha256: "a".repeat(64) },
  ],
])(
  "a saved record that marks a version private but cannot name what to lock is refused",
  (parse, record, mark) => {
    expect<unknown>(parse(record)).toEqual(record);
    expect(parse({ ...record, ...mark })).toBeUndefined();
  },
);

test("pack next points to the version after a locked one, never to edits in it", async () => {
  const { folder, studio } = await lockedStudio();
  const edits = "Make your next edits in raincoat-cast@2";
  const after = "make the version after it: pack next plan raincoat-cast@2";
  const first = await (await planNext(folder, undefined, studio)).sayYes();
  expect(first.message).toContain(edits);
  const open = await planNext(folder, undefined, studio);
  expect(open.planned.message).toContain(edits);
  const { run, yes } = await planMeme(studio, raincoatConcept, pickRaincoat);
  await studio.run(yes);
  await promoteMeme(studio, `art-${run}`);
  const { planned, sayYes } = await planNext(folder, undefined, studio);
  rmSync(join(folder, "archetypes", "raincoat-ink@2.json"));
  const partly = await planNext(folder, undefined, studio);
  const answers = [planned, await partly.sayYes(), await sayYes()];
  for (const { message } of answers) {
    expect(message).toContain(after);
    expect(message).not.toContain(edits);
  }
});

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
  const edited = { ...raincoatArchetype, about: "My edit" };
  const first = "raincoat-ink@1.json";
  writePrivateFile(folder, "archetypes", first, JSON.stringify(edited));
  expect((await refusedPlan(folder)).message).toContain(
    "save a copy beside it as raincoat-ink@3.json, with version 3 in it",
  );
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
