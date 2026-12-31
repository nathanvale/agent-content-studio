import { expect, test } from "bun:test";
import { renameSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { unchangedEffects } from "agent-cli-kernel";
import {
  hasNextVersions,
  writeNextVersions,
} from "../src/commands/pack-next-write.ts";
import { nextPlanFor } from "../src/commands/pack-next-choice.ts";
import { jsonIn, planNext, privateFiles } from "./support/pack-next.ts";
import {
  memePack,
  privateFolderWith,
  privateLooks,
  raincoatArchetype,
  raincoatPack,
  secretWord,
  writePrivateFile,
} from "./support/private-packs.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

const wrongYes = "0".repeat(64);

async function refusedNext(folder: string, pack = "raincoat-cast@1") {
  const before = privateFiles(folder);
  const { studio, planned } = await planNext(folder, pack);
  const written = await studio.run(["pack", "next", pack, "--yes", wrongYes]);
  for (const refused of [planned, written]) {
    expect(refused.causeCode).toBe("DOMAIN_PACK_UNREADABLE");
    expect(refused.effects).toEqual(unchangedEffects);
    for (const hidden of [folder, privateLooks, secretWord])
      expect(refused.message).not.toContain(hidden);
  }
  expect(privateFiles(folder)).toEqual(before);
  return planned.message;
}

function readyFiles(folder: string) {
  const plan = nextPlanFor(folder, "raincoat-cast@1", new Set());
  if (!plan.ok) throw new Error(plan.cause);
  return [...plan.value.packFiles, ...plan.value.archetypeFiles];
}

test("a wrong yes changes nothing", async () => {
  const folder = privateFolderWith();
  const before = privateFiles(folder);
  const refused = await skeleton({ privateFolder: folder }).run([
    "pack",
    "next",
    "raincoat-cast@1",
    "--yes",
    wrongYes,
  ]);
  expect(refused.causeCode).toBe("DOMAIN_YES_MISMATCH");
  expect(privateFiles(folder)).toEqual(before);
});

test.each([
  ["raincoat-cast", "is not a Pack with its version"],
  ["raincoat-cast@9", "The private folder holds no Pack raincoat-cast@9"],
  ["beach-day@1", "Pack beach-day@1 is built in"],
])("%s is refused by name", async (pack, cause) => {
  expect(await refusedNext(privateFolderWith(), pack)).toContain(cause);
});

test.each([
  "raincoat-cast@2 (1).json",
  "raincoat-cast@1 2.json",
  "Raincoat-Cast@2.json",
  "raincoat-cast@2.JSON",
])(
  "%s, a copy that a sync renamed, is refused by its file name",
  async (name) => {
    const folder = privateFolderWith({
      "raincoat-cast@1.json": raincoatPack,
      [name]: memePack("raincoat-cast", { props: {} }, 2),
    });
    expect(await refusedNext(folder)).toContain(JSON.stringify(name));
  },
);

test.each([
  "raincoat-ink@2 (1).json",
  "raincoat-ink@1 2.json",
  "Raincoat-Ink@2.json",
  "raincoat-ink@2.JSON",
])(
  "%s, a renamed copy of an Archetype that would change, is refused by its file name",
  async (name) => {
    const folder = privateFolderWith(undefined, {
      "raincoat-ink@1.json": raincoatArchetype,
      [name]: { ...raincoatArchetype, version: 2 },
    });
    expect(await refusedNext(folder)).toContain(
      `The archetypes folder holds ${JSON.stringify(name)}`,
    );
  },
);

test.each([
  ["breaks the format", { ...raincoatPack, [secretWord]: secretWord }],
  ["holds another version", { ...raincoatPack, version: 3 }],
])("a Pack that %s is refused without quoting it", async (_, pack) => {
  const folder = privateFolderWith({ "raincoat-cast@1.json": pack });
  expect(await refusedNext(folder)).toContain("Private Pack raincoat-cast@1");
});

test("a Pack that uses one name twice is refused, so no entry is lost from the new version", async () => {
  const folder = privateFolderWith();
  writePrivateFile(
    folder,
    "packs",
    "raincoat-cast@1.json",
    JSON.stringify(raincoatPack).replace(
      '"settings":',
      '"settings":{},"settings":',
    ),
  );
  expect(await refusedNext(folder)).toContain("two entries with one name");
});

test("a later version that cannot be read is named and left alone, never skipped", async () => {
  const folder = privateFolderWith();
  writePrivateFile(folder, "packs", "raincoat-cast@2.json", "{ my edit");
  expect(await refusedNext(folder)).toContain("Private Pack raincoat-cast@2");
});

test("a link in the place of the next version is not followed", async () => {
  const folder = privateFolderWith();
  symlinkSync(
    join(folder, "elsewhere.json"),
    join(folder, "packs", "raincoat-cast@2.json"),
  );
  expect(await refusedNext(folder)).toContain("no symbolic or hard link");
});

test("no private folder, and a missing one, each say so", async () => {
  const command = ["pack", "next", "plan", "raincoat-cast@1"];
  const none = await skeleton({ privateFolder: null }).run(command);
  expect(none.message).toContain("No private folder is set");
  const missing = join(testFolder("pack-next-"), "gone");
  const gone = await skeleton({ privateFolder: missing }).run(command);
  expect(gone.message).toContain("The private folder is missing");
  expect(gone.message).not.toContain(missing);
});

test("a file that appears at the new name after the Plan is never written over", () => {
  const folder = privateFolderWith();
  const files = readyFiles(folder);
  writePrivateFile(folder, "packs", "raincoat-cast@2.json", "mine");
  expect(() => {
    writeNextVersions(folder, files);
  }).toThrow("packs/raincoat-cast@2.json could not be saved");
  expect(hasNextVersions(folder, files)).toBe(false);
  expect(privateFiles(folder)["packs/raincoat-cast@2.json"]).toBe("mine");
});

test("the next number is above every file of that name, hidden ones too", async () => {
  const folder = privateFolderWith(undefined, {
    "raincoat-ink@1.json": raincoatArchetype,
  });
  writePrivateFile(folder, "archetypes", ".raincoat-ink@7.json.tmp-1", "x");
  writePrivateFile(folder, "packs", "RAINCOAT-cast@4.txt", "notes");
  await (await planNext(folder)).sayYes();
  expect(jsonIn(folder, "archetypes/raincoat-ink@8.json")).toMatchObject({
    packs: ["ink-style@1", "raincoat-cast@5"],
  });
});

test("the next number is above a built-in Pack of that name", () => {
  const plan = nextPlanFor(
    privateFolderWith(),
    "raincoat-cast@1",
    new Set(["raincoat-cast@6"] as const),
  );
  expect(plan.ok && plan.value.to).toBe("raincoat-cast@7");
});

test("a next version that has a built-in Pack's name and number is refused, so no Archetype is made to name it", () => {
  const folder = privateFolderWith({
    "raincoat-cast@1.json": raincoatPack,
    "raincoat-cast@6.json": { ...raincoatPack, version: 6 },
  });
  const plan = nextPlanFor(
    folder,
    "raincoat-cast@1",
    new Set(["raincoat-cast@6"] as const),
  );
  expect(plan).toEqual({
    ok: false,
    cause:
      "Private Pack raincoat-cast@6 has the same name and version as a built-in Pack",
    repair:
      "Give the private Pack another name, then run pack next plan again.",
  });
});

test("a full packs folder has room for a next version, because the one before it drops out of use", async () => {
  const folder = privateFolderWith();
  for (let at = 0; at < 199; at += 1)
    writePrivateFile(folder, "packs", `spare-${String(at)}@1.json`, "{}");
  const { studio, sayYes } = await planNext(folder);
  expect((await sayYes()).causeCode).toBe("SUCCESS_COMPLETED");
  const listed = await studio.run(["archetype", "list"]);
  expect(listed.message).not.toContain("more than 200");
  expect(listed.message).toContain("Not in use:");
});

test("a run that stopped in a full packs folder is finished by a new Plan", async () => {
  const folder = privateFolderWith();
  for (let at = 0; at < 199; at += 1)
    writePrivateFile(folder, "packs", `spare-${String(at)}@1.json`, "{}");
  const [pack] = readyFiles(folder);
  if (pack === undefined) throw new Error("no Pack was planned");
  writeNextVersions(folder, [pack]);
  const before = privateFiles(folder);
  const { studio, planned, sayYes } = await planNext(folder);
  expect(planned.causeCode, planned.message).toBe("SUCCESS_UNCHANGED");
  expect((await sayYes()).causeCode).toBe("SUCCESS_COMPLETED");
  expect(privateFiles(folder)).toMatchObject(before);
  expect(jsonIn(folder, "archetypes/raincoat-ink@2.json")).toMatchObject({
    packs: ["ink-style@1", "raincoat-cast@2"],
  });
  const listed = await studio.run(["archetype", "list"]);
  expect(listed.message).not.toContain("more than 200");
});

test("a folder with more than 200 Packs in use is refused", async () => {
  const folder = privateFolderWith();
  for (let at = 0; at < 200; at += 1)
    writePrivateFile(folder, "packs", `spare-${String(at)}@1.json`, "{}");
  expect(await refusedNext(folder)).toContain("more than 200");
});

test.each(["packs", "archetypes"] as const)(
  "a %s folder that is a link is refused",
  async (part) => {
    const folder = privateFolderWith();
    const elsewhere = join(testFolder("pack-next-"), part);
    renameSync(join(folder, part), elsewhere);
    symlinkSync(elsewhere, join(folder, part));
    expect(await refusedNext(folder)).toContain(
      `The ${part} folder in the private folder is a link or a file`,
    );
  },
);

test("a newer Archetype that iCloud has not downloaded is refused, because it may name the Pack", async () => {
  const folder = privateFolderWith();
  writePrivateFile(folder, "archetypes", ".raincoat-ink@2.json.icloud", "x");
  expect(await refusedNext(folder)).toContain(
    "Private Archetype raincoat-ink@2 went missing while it was read, or iCloud has not downloaded it to this computer. Download it in Finder, then run pack next plan again.",
  );
});

test("a Pack that iCloud has not downloaded is refused, not passed over", async () => {
  const folder = privateFolderWith();
  writePrivateFile(folder, "packs", ".raincoat-cast@2.json.icloud", "x");
  expect(await refusedNext(folder)).toContain("iCloud has not downloaded it");
});

test("a Pack with the highest version number has no next one", async () => {
  const highest = Number.MAX_SAFE_INTEGER;
  const pack = `raincoat-cast@${String(highest)}`;
  const folder = privateFolderWith({
    [`${pack}.json`]: { ...raincoatPack, version: highest },
  });
  expect(await refusedNext(folder, pack)).toContain("has no next version");
});

test("a Pack whose next version would be one byte too large is refused", async () => {
  const sized = (count: number, more: number) =>
    memePack(
      "raincoat-cast",
      {
        props: Object.fromEntries(
          Array.from({ length: count }, (_, at) => [
            `prop-${String(1000 + at)}`,
            { looksLike: "x".repeat(at < more ? 101 : 100), meaning: "x" },
          ]),
        ),
      },
      9,
    );
  const bytes = (count: number) => JSON.stringify(sized(count, 0)).length;
  const limit = 256 * 1024;
  const count = Math.floor((limit - bytes(1)) / (bytes(2) - bytes(1))) + 1;
  const full = sized(count, limit - bytes(count));
  expect(JSON.stringify(full)).toHaveLength(limit);
  const folder = privateFolderWith({ "raincoat-cast@9.json": full });
  expect(await refusedNext(folder, "raincoat-cast@9")).toContain(
    "would be larger than 256 KiB",
  );
});

test("a one-line Pack too large to space out is saved so it can be read back", async () => {
  const large = memePack("raincoat-cast", {
    props: Object.fromEntries(
      Array.from({ length: 1700 }, (_, at) => [
        `prop-${String(at)}`,
        { looksLike: "x".repeat(100), meaning: "made up" },
      ]),
    ),
  });
  const folder = privateFolderWith({ "raincoat-cast@1.json": large });
  const done = await (await planNext(folder)).sayYes();
  expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
  expect(jsonIn(folder, "packs/raincoat-cast@2.json")).toEqual({
    ...large,
    version: 2,
  });
});
