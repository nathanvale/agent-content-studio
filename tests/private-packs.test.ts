import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { sha256Of } from "../src/keep/rules.ts";
import {
  collectAllFiles,
  fieldIn,
  listIn,
  madeUpConcept,
  planMeme,
  planPromoteMeme,
  promoteMeme,
  setTestSpendingCap,
} from "./support/meme.ts";
import {
  listFor,
  namesIn,
  pickRaincoat,
  hiddenDetail,
  memePack,
  privateFolderWith,
  privateLooks,
  privateMeaning,
  privatePicture,
  raincoatArchetype,
  raincoatConcept,
  raincoatPack,
  writePrivateFile,
} from "./support/private-packs.ts";
import { makePreview, skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

describe("private Packs and Archetypes in use", () => {
  test("lists and briefs a private Archetype beside the built-in ones", async () => {
    const studio = skeleton({
      privateFolder: privateFolderWith(
        {
          "raincoat-cast@1.json": raincoatPack,
        },
        {
          "raincoat-ink@1.json": {
            ...raincoatArchetype,
            packs: [...raincoatArchetype.packs, "dry-wit@1"],
          },
        },
      ),
    });
    const listed = await studio.run(["archetype", "list"]);
    expect(namesIn(listed.data, "archetypes")).toEqual([
      "beach-ink",
      "beach-paper",
      "dry-pun",
      "dry-wit",
      "raincoat-ink",
    ]);
    expect(listed.data).toMatchObject({
      broken: [],
      brokenPacks: [],
      privateFolder: { status: "read" },
    });
    const brief = await studio.run(["meme", "brief", ...pickRaincoat]);
    expect(brief.causeCode, brief.message).toBe("SUCCESS_UNCHANGED");
    expect(JSON.stringify(brief.data)).toContain(privateMeaning);
  });

  test("plans, makes and keeps a meme with a private item, and sends the picture without its hidden details", async () => {
    const privateFolder = privateFolderWith();
    const studio = skeleton({ privateFolder });
    await setTestSpendingCap(studio.stateRoot);
    const { plan, run, yes } = await planMeme(
      studio,
      raincoatConcept,
      pickRaincoat,
    );
    expect(fieldIn(plan.data, "finishedPrompt")).toContain(privateLooks);
    expect(JSON.stringify(plan)).not.toContain(privateFolder);
    const made = await studio.run(yes);
    expect(made.causeCode, made.message).toBe("SUCCESS_COMPLETED");
    const promoted = await promoteMeme(studio, `art-${run}`);
    expect(promoted.causeCode, promoted.message).toBe("SUCCESS_COMPLETED");

    const saved = collectAllFiles(studio.stateRoot).map((path) =>
      readFileSync(path),
    );
    expect(Buffer.from(privatePicture).includes(hiddenDetail)).toBe(true);
    expect(saved.some((bytes) => bytes.includes(privateLooks))).toBe(true);
    for (const text of [hiddenDetail, privateMeaning, privateFolder])
      expect(saved.some((bytes) => bytes.includes(text))).toBe(false);
    const kept = studio.fakes.keep.puts.flatMap(({ name, files }) => [
      Buffer.from(name),
      ...files.map(({ bytes }) => Buffer.from(bytes)),
    ]);
    const asked = studio.fakes.imageStudio.sent.flatMap(
      ({ prompt, references: pictures }) => [
        Buffer.from(prompt),
        ...pictures.map(({ bytes }) => Buffer.from(bytes)),
      ],
    );
    for (const parts of [kept, asked]) {
      expect(parts.some((bytes) => bytes.includes(privateLooks))).toBe(true);
      for (const text of [hiddenDetail, privateMeaning, privateFolder])
        expect(parts.some((bytes) => bytes.includes(text))).toBe(false);
    }
    const references = listIn(plan.data, "references");
    expect(references).toHaveLength(2);
    const sent = fieldIn(references[1], "sha256");
    expect(sent).not.toBe(sha256Of(privatePicture));
    expect(saved.some((bytes) => sha256Of(bytes) === sent)).toBe(true);
  });

  test("a private Pack edited after the Plan makes the yes stale", async () => {
    const privateFolder = privateFolderWith();
    const studio = skeleton({ privateFolder });
    await setTestSpendingCap(studio.stateRoot);
    const { yes } = await planMeme(studio, raincoatConcept, pickRaincoat);
    writePrivateFile(
      privateFolder,
      "packs",
      "raincoat-cast@1.json",
      JSON.stringify(raincoatPack).replace(privateMeaning, "another meaning"),
    );
    const refused = await studio.run(yes);
    expect(refused.causeCode).toBe("DOMAIN_YES_MISMATCH");
  });

  test("no private folder leaves only the built-in Archetypes", async () => {
    const listed = await listFor(null);
    expect(listed.data).toMatchObject({
      privateFolder: { status: "not-set" },
      brokenPacks: [],
    });
    expect(namesIn(listed.data, "archetypes")).toHaveLength(4);
  });

  test("a private folder with no packs folder is read and adds nothing", async () => {
    const listed = await listFor(testFolder("private-bare-"));
    expect(listed.data).toMatchObject({ privateFolder: { status: "read" } });
    expect(namesIn(listed.data, "archetypes")).toHaveLength(4);
  });
});

describe("a broken private folder leaves other work alone", () => {
  test("audio and a built-in Archetype still work beside a broken private Pack and a missing folder", async () => {
    const folders = [
      privateFolderWith({ "raincoat-cast@1.json": { broken: true } }),
      join(testFolder("private-gone-"), "not-there"),
    ];
    for (const privateFolder of folders) {
      const studio = skeleton({ privateFolder });
      expect(await makePreview(studio, "run-beside-broken")).toBe(
        "art-run-beside-broken",
      );
      const { plan } = await planMeme(studio, madeUpConcept, [
        "--archetype",
        "beach-ink",
      ]);
      expect(plan.causeCode).toBe("SUCCESS_UNCHANGED");
    }
  });

  test("planning and making leave the private folder as it was, and approving adds exactly the two lock records, once", async () => {
    const privateFolder = privateFolderWith();
    const contents = () =>
      Object.fromEntries(
        collectAllFiles(privateFolder).map((path) => [
          relative(privateFolder, path),
          sha256Of(readFileSync(path)),
        ]),
      );
    const before = contents();
    const studio = skeleton({ privateFolder });
    await setTestSpendingCap(studio.stateRoot);
    const { run, yes } = await planMeme(studio, raincoatConcept, pickRaincoat);
    expect(contents()).toEqual(before);
    const made = await studio.run(yes);
    expect(made.causeCode, made.message).toBe("SUCCESS_COMPLETED");
    const promote = await planPromoteMeme(studio, `art-${run}`);
    expect(contents()).toEqual(before);
    const promoted = await studio.run(promote.yes);
    expect(promoted.causeCode, promoted.message).toBe("SUCCESS_COMPLETED");
    const approved = contents();
    expect(approved).toMatchObject(before);
    expect(Object.keys(approved).toSorted()).toEqual(
      [
        ...Object.keys(before),
        "locked/archetypes.raincoat-ink@1.json",
        "locked/packs.raincoat-cast@1.json",
      ].toSorted(),
    );
    expect((await studio.run(promote.yes)).causeCode).toBe(
      "DOMAIN_IMAGE_FINAL",
    );
    expect(contents()).toEqual(approved);
  });

  test("a private style picture is recorded by the fingerprint of what was sent", async () => {
    const privateFolder = privateFolderWith(
      {
        "raincoat-cast@1.json": raincoatPack,
        "own-style@1.json": memePack("own-style", {
          style: {
            rules: "soft pencil",
            image: { file: "raincoat.png", sha256: sha256Of(privatePicture) },
          },
        }),
      },
      {
        "raincoat-ink@1.json": {
          ...raincoatArchetype,
          packs: ["own-style@1", "raincoat-cast@1"],
        },
      },
    );
    const { plan } = await planMeme(
      skeleton({ privateFolder }),
      raincoatConcept,
      pickRaincoat,
    );
    const sent = fieldIn(listIn(plan.data, "references")[0], "sha256");
    expect(sent).not.toBe(sha256Of(privatePicture));
    expect(fieldIn(fieldIn(plan.data, "style"), "imageSha256")).toBe(sent);
  });
});
