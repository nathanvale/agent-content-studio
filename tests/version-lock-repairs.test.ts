import { expect, test } from "bun:test";
import { chmodSync, linkSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";

import { planMeme, planPromoteMeme, promoteMeme } from "./support/meme.ts";
import { jsonIn, planNext, privateFiles } from "./support/pack-next.ts";
import {
  pickRaincoat,
  raincoatConcept,
  raincoatPack,
  refusedPlan,
  writePrivateFile,
} from "./support/private-packs.ts";

import {
  packLock,
  recordOf,
  saveLockRecord,
  studioWithPreview,
  lockedStudio,
  stageOf,
} from "./support/version-lock.ts";

test.each([
  ["locked", "could not be locked (EACCES)"],
  [".", "could not be made (EACCES)"],
])(
  "a lock that cannot be saved in %s stops before any copy is kept, says why, and the same yes finishes it once mended",
  async (closed, cause) => {
    const { folder, studio, artifact } = await studioWithPreview();
    if (closed === "locked") mkdirSync(join(folder, closed));
    const { yes } = await planPromoteMeme(studio, artifact);
    chmodSync(join(folder, closed), 0o500);
    const stopped = await studio.run(yes);
    chmodSync(join(folder, closed), 0o700);
    expect(stopped.causeCode).toMatch(/^DOMAIN_CHANGE_/);
    expect(stopped.message).toContain(cause);
    expect(stopped.message).toContain("Check that your user can write in the");
    expect(JSON.stringify(stopped)).not.toContain(folder);
    expect(stopped.effects).toMatchObject({
      uncertain: ["pack.lock"],
      remaining: ["keep.copy", "record.final"],
    });
    expect(await stageOf(studio, artifact)).toBe("preview");
    expect(studio.fakes.keep.puts).toEqual([]);
    expect((await studio.run(yes)).causeCode).toBe("SUCCESS_COMPLETED");
  },
);

test("a private folder that cannot be opened is named as that, and the same yes works once mended", async () => {
  const { folder, studio, artifact } = await studioWithPreview();
  const { yes } = await planPromoteMeme(studio, artifact);
  chmodSync(folder, 0o600);
  const refused = [
    await studio.run(["artifact", "promote", "plan", artifact]),
    await studio.run(yes),
  ];
  chmodSync(folder, 0o700);
  for (const { causeCode, message } of refused) {
    expect(causeCode).toBe("DOMAIN_PACK_UNREADABLE");
    expect(message).toContain(
      "The private folder cannot be opened (EACCES). Check that your user can read and open it",
    );
    expect(message).not.toContain(folder);
  }
  expect((await studio.run(yes)).causeCode).toBe("SUCCESS_COMPLETED");
});

test("a file where the locked folder belongs is named as that, and moving it out mends it", async () => {
  const { folder, studio, artifact } = await studioWithPreview();
  const { yes } = await planPromoteMeme(studio, artifact);
  const parked = writePrivateFile(folder, "packs", "parked", "not a folder");
  renameSync(parked, join(folder, "locked"));
  for (const refused of [
    await refusedPlan(folder),
    await studio.run(yes),
    (await planNext(folder, undefined, studio)).planned,
  ]) {
    expect(refused.message).toContain(
      "locked in the private folder is a link or a file, and the lock records need a real folder of that name. Move it out of the private folder",
    );
    expect(refused.message).not.toContain(folder);
  }
  renameSync(join(folder, "locked"), parked);
  expect((await studio.run(yes)).causeCode).toBe("SUCCESS_COMPLETED");
});

test("a damaged lock record with no backup can be moved out, and the next final picture locks again", async () => {
  const { folder, studio, preview, artifact } = await studioWithPreview();
  const second = await preview();
  await promoteMeme(studio, artifact);
  saveLockRecord(folder, "");
  const refused = await studio.run(["artifact", "promote", "plan", second]);
  expect(refused.message).toContain(
    "With no backup, move that one file out of the private folder: its lock is then forgotten",
  );
  renameSync(join(folder, packLock), join(folder, "old-lock"));
  expect((await promoteMeme(studio, second)).causeCode).toBe(
    "SUCCESS_COMPLETED",
  );
  expect(jsonIn(folder, packLock)).toEqual(
    recordOf("packs", "raincoat-cast@1", raincoatPack),
  );
});

test.each([
  ["torn", "{ torn"],
  [
    "for another version",
    JSON.stringify(recordOf("packs", "raincoat-cast@2", raincoatPack)),
  ],
  [
    "for an Archetype",
    JSON.stringify(recordOf("archetypes", "raincoat-cast@1", raincoatPack)),
  ],
  [
    "of a later format",
    JSON.stringify({
      ...recordOf("packs", "raincoat-cast@1", raincoatPack),
      lockFormat: 2,
    }),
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
