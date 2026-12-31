import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import beachDayPack from "../packs/beach-day@1.json" with { type: "json" };
import {
  fieldIn,
  listIn,
  madeUpConcept,
  writeConcept,
} from "./support/meme.ts";
import {
  listFor,
  namesIn,
  refusedPlan,
  secretWord,
  memePack,
  privateFolderWith,
  raincoatArchetype,
  raincoatConcept,
  raincoatPack,
  writePrivateFile,
} from "./support/private-packs.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

describe("a private folder that cannot be used says which way", () => {
  const missing = () => join(testFolder("private-gone-"), "not-there");
  const plainFile = () => {
    const path = join(testFolder("private-file-"), "file");
    writeFileSync(path, "x");
    return path;
  };
  const linkedPacks = () => {
    const folder = testFolder("private-link-");
    symlinkSync(join(privateFolderWith(), "packs"), join(folder, "packs"));
    return folder;
  };
  const crowded = () => {
    const folder = testFolder("private-crowd-");
    for (let index = 1; index <= 201; index += 1)
      writePrivateFile(folder, "archetypes", `a${String(index)}@1.json`, "{}");
    return folder;
  };
  test.each([
    ["missing", missing, "The private folder is missing"],
    ["a file", plainFile, "The private folder is not a folder"],
    ["linked packs", linkedPacks, "is a link or a file"],
    ["too many files", crowded, "holds more than 200 JSON files"],
  ])("%s", async (_label, make, words) => {
    const folder = make();
    const listed = await listFor(folder);
    expect(listed.message).toContain(words);
    expect(listed.data).toMatchObject({
      privateFolder: { status: "not-used" },
    });
    expect(namesIn(listed.data, "archetypes")).toHaveLength(4);
    const refused = await refusedPlan(folder);
    expect(refused.causeCode).toBe("DOMAIN_ARCHETYPE_INVALID");
    expect(refused.message).toContain(words);
    expect(JSON.stringify([listed, refused])).not.toContain(folder);
  });

  test.each(["", "packs", "archetypes"])(
    "a folder this user cannot open (%p)",
    async (part) => {
      const folder = privateFolderWith();
      chmodSync(join(folder, part), 0o000);
      try {
        const listed = await listFor(folder);
        expect(listed.message).toContain("cannot be read (EACCES)");
        expect(JSON.stringify(listed)).not.toContain(folder);
      } finally {
        chmodSync(join(folder, part), 0o700);
      }
    },
  );

  test("a missing folder is named wherever only the built-in Archetypes are offered", async () => {
    const studio = skeleton({ privateFolder: missing() });
    const concept = writeConcept(studio, raincoatConcept);
    const plain = writeConcept(skeleton());
    const plan = ["meme", "make", "plan", "--concept"];
    for (const argv of [
      [...plan, plain],
      [...plan, concept],
      [...plan, concept, "--archetype", "beach-ink"],
      ["meme", "brief", "--archetype", "beach-ink"],
    ]) {
      const answer = await studio.run(argv);
      expect(answer.message, argv.join(" ")).toContain(
        "The private folder is missing",
      );
    }
  });

  test("a Setting that cannot be used names the settings file and never the value", async () => {
    const studio = skeleton({
      privateFolder: () => ({
        status: "unusable",
        where: "settings.json",
        cause: secretWord,
        repair: secretWord,
      }),
    });
    const listed = await studio.run(["archetype", "list"]);
    expect(listed.message).toContain(
      "Check that settings.json is one JSON object",
    );
    expect(JSON.stringify(listed)).not.toContain(secretWord);
  });
});

describe("a private Pack or Archetype that cannot be used is refused by name", () => {
  const brokenPacks: readonly (readonly [string, unknown, string])[] = [
    [
      "wrong characters",
      memePack("raincoat-cast", { characters: { [secretWord]: secretWord } }),
      "check its characters",
    ],
    [
      "wrong off-limits",
      memePack("raincoat-cast", { "off-limits": [secretWord, 4] }),
      "check its off-limits",
    ],
    [
      "wrong lens",
      memePack("raincoat-cast", { lens: { slot: secretWord } }),
      "check its lens",
    ],
    [
      "wrong style",
      memePack("raincoat-cast", {
        style: { rules: "", [secretWord]: secretWord },
      }),
      "check its style",
    ],
    ["no settings", memePack("raincoat-cast", null), "check its settings"],
    [
      "unknown setting",
      memePack("raincoat-cast", { [secretWord]: secretWord }),
      "a field or setting that a meme Pack does not have",
    ],
    [
      "unknown field",
      { ...raincoatPack, [secretWord]: secretWord },
      "a field or setting that a meme Pack does not have",
    ],
    [
      "newer format",
      { ...raincoatPack, packFormat: 2 },
      "check its $schema or packFormat",
    ],
    [
      "another version inside",
      { ...raincoatPack, version: 2 },
      "holds a different name or version from its file name",
    ],
  ];
  test.each(brokenPacks)("%s", async (_label, pack, words) => {
    const folder = privateFolderWith({ "raincoat-cast@1.json": pack });
    const refused = await refusedPlan(folder);
    expect(refused.causeCode).toBe("DOMAIN_PACK_UNREADABLE");
    expect(refused.message).toContain("Private Pack raincoat-cast@1");
    expect(refused.message).toContain(words);
    const listed = await listFor(folder);
    expect(namesIn(listed.data, "brokenPacks", "reference")).toEqual([
      "raincoat-cast@1",
    ]);
    expect(namesIn(listed.data, "broken")).toEqual(["raincoat-ink"]);
    expect(namesIn(listed.data, "archetypes")).toHaveLength(4);
    expect(JSON.stringify([refused, listed])).not.toContain(secretWord);
    expect(JSON.stringify([refused, listed])).not.toContain(folder);
  });

  test("a Pack file that is not JSON, is a link, is too large or is locked", async () => {
    const cases: readonly (readonly [(path: string) => void, string])[] = [
      [
        (path) => {
          writeFileSync(path, `{ ${secretWord}`);
        },
        "is not UTF-8 JSON",
      ],
      [
        (path) => {
          writeFileSync(path, new Uint8Array([0xff, 0xfe, 0x00]));
        },
        "is not UTF-8 JSON",
      ],
      [
        (path) => {
          renameSync(path, `${path}.moved`);
          symlinkSync(`${path}.moved`, path);
        },
        "is not a regular file of at most 256 KiB with no symbolic or hard link",
      ],
      [
        (path) => {
          writeFileSync(path, " ".repeat(256 * 1024 + 1));
        },
        "is not a regular file of at most 256 KiB with no symbolic or hard link",
      ],
      [
        (path) => {
          chmodSync(path, 0o000);
        },
        "cannot be read (EACCES)",
      ],
    ];
    for (const [change, words] of cases) {
      const folder = privateFolderWith();
      change(join(folder, "packs", "raincoat-cast@1.json"));
      const refused = await refusedPlan(folder);
      expect(refused.causeCode).toBe("DOMAIN_PACK_UNREADABLE");
      expect(refused.message).toContain(
        `Private Pack raincoat-cast@1 ${words}`,
      );
      expect(refused.message).not.toContain(secretWord);
      expect(refused.message).not.toContain(folder);
    }
  });

  test("a file ending in capital JSON is listed as badly named", async () => {
    const listed = await listFor(
      privateFolderWith({ "raincoat-cast@1.JSON": raincoatPack }, {}),
    );
    expect(namesIn(listed.data, "brokenPacks", "reference")).toEqual([
      "(file name is not name@version.json)",
    ]);
  });

  test("the newest version of a private Archetype is used, and the older one is listed as not in use", async () => {
    const listed = await listFor(
      privateFolderWith(undefined, {
        "raincoat-ink@9.json": { ...raincoatArchetype, version: 9 },
        "raincoat-ink@10.json": { ...raincoatArchetype, version: 10 },
      }),
    );
    expect(namesIn(listed.data, "broken")).toEqual([]);
    expect(namesIn(listed.data, "archetypes", "version")).toContain(10);
    expect(namesIn(listed.data, "archetypes")).toHaveLength(5);
    expect(listed.message).toContain("Not in use: raincoat-ink@9.");
  });

  test("a newest Archetype that cannot be used is refused, and the older one is never used in its place", async () => {
    const folder = privateFolderWith(undefined, {
      "raincoat-ink@1.json": raincoatArchetype,
      "raincoat-ink@2.json": { torn: true },
    });
    expect(namesIn((await listFor(folder)).data, "broken")).toEqual([
      "raincoat-ink",
    ]);
    expect((await refusedPlan(folder)).causeCode).toBe(
      "DOMAIN_ARCHETYPE_INVALID",
    );
  });

  test("a Pack is used by its exact version, however many newer ones there are", async () => {
    const folder = privateFolderWith({
      "raincoat-cast@1.json": raincoatPack,
      "raincoat-cast@2.json": { ...raincoatPack, version: 2 },
      "raincoat-cast@3.json": { ...raincoatPack, version: 3 },
    });
    const listed = await listFor(folder);
    const raincoat = listIn(listed.data, "archetypes").find(
      (entry) => fieldIn(entry, "name") === "raincoat-ink",
    );
    expect(namesIn(raincoat, "packs", "reference")).toEqual([
      "ink-style@1",
      "raincoat-cast@1",
    ]);
    expect(listed.message).toContain("Not in use: raincoat-cast@2.");
  });

  test("older versions do not count towards the 200 files", async () => {
    const folder = privateFolderWith();
    for (let version = 2; version <= 230; version += 1) {
      writePrivateFile(
        folder,
        "archetypes",
        `raincoat-ink@${String(version)}.json`,
        JSON.stringify({ ...raincoatArchetype, version }),
      );
      writePrivateFile(
        folder,
        "packs",
        `raincoat-cast@${String(version)}.json`,
        JSON.stringify({ ...raincoatPack, version }),
      );
    }
    const listed = await listFor(folder);
    expect(listed.data).toMatchObject({ privateFolder: { status: "read" } });
    expect(namesIn(listed.data, "archetypes", "version")).toContain(230);
  });

  test("a badly named file is counted without showing its name", async () => {
    const listed = await listFor(
      privateFolderWith({ [`${secretWord}.json`]: raincoatPack }, {}),
    );
    expect(namesIn(listed.data, "brokenPacks", "reference")).toEqual([
      "(file name is not name@version.json)",
    ]);
    expect(JSON.stringify(listed)).not.toContain(secretWord);
  });

  test("a Pack or Archetype that has a built-in one's name never wins silently, either way", async () => {
    const samePack = privateFolderWith(
      { "beach-day@1.json": { ...beachDayPack } },
      {},
    );
    const pack = await refusedPlan(samePack, "beach-ink", madeUpConcept);
    expect(pack.causeCode).toBe("DOMAIN_PACK_UNREADABLE");
    expect(pack.message).toContain(
      "Private Pack beach-day@1 has the same name and version as a built-in Pack",
    );
    const withNewer = privateFolderWith(
      {
        "beach-day@1.json": { ...beachDayPack },
        "beach-day@2.json": { ...beachDayPack, version: 2 },
      },
      {},
    );
    const older = await refusedPlan(withNewer, "beach-ink", madeUpConcept);
    expect(older.message).toContain(
      "Private Pack beach-day@1 has the same name and version as a built-in Pack",
    );
    const sameArchetype = privateFolderWith(undefined, {
      "beach-ink@2.json": {
        ...raincoatArchetype,
        name: "beach-ink",
        version: 2,
      },
      "meme-image@1.json": { ...raincoatArchetype, name: "meme-image" },
    });
    const archetype = await refusedPlan(
      sameArchetype,
      "beach-ink",
      madeUpConcept,
    );
    expect(archetype.causeCode).toBe("DOMAIN_ARCHETYPE_INVALID");
    expect(archetype.message).toContain(
      "Private Archetype beach-ink has the same name as a built-in Archetype",
    );
    const listed = await listFor(sameArchetype);
    expect(namesIn(listed.data, "broken")).toEqual(["beach-ink", "meme-image"]);
  });

  test("a newer Archetype that iCloud has not downloaded is refused, and the older one is not used instead", async () => {
    const folder = privateFolderWith();
    writePrivateFile(folder, "archetypes", ".raincoat-ink@2.json.icloud", "x");
    const refused = await refusedPlan(folder);
    expect(refused.causeCode).toBe("DOMAIN_ARCHETYPE_INVALID");
    expect(refused.message).toContain("iCloud has not downloaded it");
  });

  test("an Archetype that names an absent Pack, or does not follow the format, is refused", async () => {
    const absent = await refusedPlan(privateFolderWith({}));
    expect(absent.causeCode).toBe("DOMAIN_ARCHETYPE_INVALID");
    expect(absent.message).toContain(
      "names Pack raincoat-cast@1, which is neither built in nor in the private folder",
    );
    const malformed = await refusedPlan(
      privateFolderWith(undefined, {
        "raincoat-ink@1.json": { ...raincoatArchetype, [secretWord]: 1 },
      }),
    );
    expect(malformed.causeCode).toBe("DOMAIN_ARCHETYPE_INVALID");
    expect(malformed.message).toContain(
      "Private Archetype raincoat-ink does not follow the Archetype format",
    );
    expect(malformed.message).not.toContain(secretWord);
  });

  test("a built-in Archetype that names a private Pack is refused", async () => {
    const studio = skeleton({
      privateFolder: privateFolderWith(undefined, {}),
      archetypes: [raincoatArchetype],
    });
    const listed = await studio.run(["archetype", "list"]);
    expect(listIn(listed.data, "broken")).toMatchObject([
      {
        name: "raincoat-ink",
        cause:
          "Built-in Archetype raincoat-ink names Pack raincoat-cast@1, which only the private folder holds",
      },
    ]);
  });

  test("two Packs that disagree on an item name the list and never the item", async () => {
    const other = memePack("other-cast", {
      characters: {
        [secretWord]: { looksLike: "one look", meaning: "one meaning" },
      },
    });
    const refused = await refusedPlan(
      privateFolderWith(
        {
          "other-cast@1.json": other,
          "raincoat-cast@1.json": memePack("raincoat-cast", {
            characters: {
              [secretWord]: { looksLike: "two looks", meaning: "two meanings" },
            },
          }),
        },
        {
          "raincoat-ink@1.json": {
            ...raincoatArchetype,
            packs: ["ink-style@1", "raincoat-cast@1", "other-cast@1"],
          },
        },
      ),
    );
    expect(refused.causeCode).toBe("DOMAIN_PACK_UNREADABLE");
    expect(refused.message).toContain("other-cast@1 and raincoat-cast@1");
    expect(refused.message).toContain("characters");
    expect(refused.message).not.toContain(secretWord);
  });
});

describe("private pictures", () => {
  const damage: readonly (readonly [string, (path: string) => void, string])[] =
    [
      ["missing", unlinkSync, "is missing"],
      [
        "changed",
        (path) => {
          writeFileSync(path, "another picture");
        },
        "has a different fingerprint",
      ],
      [
        "linked",
        (path) => {
          renameSync(path, `${path}.moved`);
          symlinkSync(`${path}.moved`, path);
        },
        "is not a regular file of at most 20 MiB with no symbolic or hard link",
      ],
      [
        "locked",
        (path) => {
          chmodSync(path, 0o000);
        },
        "is unreadable (EACCES)",
      ],
    ];
  test.each(damage)(
    "a %s picture is refused by Pack and role, not by file name",
    async (_label, change, words) => {
      const folder = privateFolderWith();
      change(join(folder, "packs", "raincoat.png"));
      const refused = await refusedPlan(folder);
      expect(refused.causeCode).toBe("DOMAIN_PACK_UNREADABLE");
      expect(refused.message).toContain(
        `Private Pack raincoat-cast@1 character image ${words}`,
      );
      expect(refused.message).not.toContain("raincoat.png");
      expect(refused.message).not.toContain(folder);
    },
  );
});
