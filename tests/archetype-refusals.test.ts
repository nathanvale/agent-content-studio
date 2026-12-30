import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256Of } from "../src/keep/rules.ts";
import { createPictureBytes } from "./support/picture-bytes.ts";
import { skeleton } from "./support/skeleton.ts";
import { madeUpConcept, textWith, writeConcept } from "./support/meme.ts";
import { testFolder } from "./support/test-folder.ts";

function makePng(seed: number): {
  readonly bytes: Uint8Array;
  readonly sha256: string;
} {
  const bytes = createPictureBytes({
    width: 8,
    height: 8,
    colorType: 2,
    bitDepth: 8,
    interlace: 0,
    seed,
  });
  return { bytes, sha256: sha256Of(bytes) };
}

function packHeader(name: string, version = 1) {
  return {
    $schema: "urn:agent-content-studio:pack-format:1",
    packFormat: 1,
    name,
    version,
  };
}

describe("Archetype, Pack, item and image refusals happen in the Plan and create nothing", () => {
  test("refuses an unknown Archetype and lists available names", async () => {
    const studio = skeleton();
    const concept = writeConcept(studio);
    const refused = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      concept,
      "--archetype",
      "unknown-style",
    ]);
    expect(refused).toMatchObject({
      causeCode: "DOMAIN_ARCHETYPE_INVALID",
      data: null,
      message: textWith("beach-ink, beach-paper"),
    });
    expect(existsSync(studio.stateRoot)).toBe(false);
  });

  test.each(["meme-image", "audio-overview"])(
    "refuses Plain Archetype %s with --archetype and says to leave the flag out",
    async (plain) => {
      const studio = skeleton();
      const concept = writeConcept(studio);
      const refused = await studio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        concept,
        "--archetype",
        plain,
      ]);
      expect(refused).toMatchObject({
        causeCode: "DOMAIN_ARCHETYPE_INVALID",
        data: null,
        message: textWith("Leave --archetype out"),
      });
      expect(existsSync(studio.stateRoot)).toBe(false);
    },
  );

  test("refuses an Archetype that names a missing Pack or has no style", async () => {
    const folder = testFolder("packs-missing-");
    const contentPack = {
      ...packHeader("content-only"),
      settings: {
        characters: {
          crab: { looksLike: "red crab", meaning: "a crab" },
        },
      },
    };
    const studio = skeleton({
      packsFolder: folder,
      packs: [contentPack],
      archetypes: [
        {
          name: "missing-pack",
          version: 1,
          about: "Names a missing pack.",
          packs: ["absent@1"],
        },
        {
          name: "no-style",
          version: 1,
          about: "Has no style pack.",
          packs: ["content-only@1"],
        },
      ],
    });
    const concept = writeConcept(studio);
    expect(
      await studio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        concept,
        "--archetype",
        "missing-pack",
      ]),
    ).toMatchObject({
      causeCode: "DOMAIN_PACK_UNREADABLE",
      message: textWith("absent@1"),
    });
    expect(
      await studio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        concept,
        "--archetype",
        "no-style",
      ]),
    ).toMatchObject({
      causeCode: "DOMAIN_ARCHETYPE_INVALID",
      message: textWith("no style"),
    });
    expect(existsSync(studio.stateRoot)).toBe(false);
  });

  test("refuses two Packs that disagree on style or on an unused item, with identical message when swapped", async () => {
    const folder = testFolder("packs-conflict-");
    const imgA = makePng(1);
    const imgB = makePng(2);
    writeFileSync(join(folder, "a.png"), imgA.bytes);
    writeFileSync(join(folder, "b.png"), imgB.bytes);
    const styleA = {
      ...packHeader("alpha-style"),
      settings: {
        style: {
          rules: "thin lines",
          image: { file: "a.png", sha256: imgA.sha256 },
        },
      },
    };
    const styleB = {
      ...packHeader("beta-style"),
      settings: {
        style: {
          rules: "thick lines",
          image: { file: "b.png", sha256: imgB.sha256 },
        },
      },
    };
    const styleBSameWordsSameHash = {
      ...packHeader("beta-same"),
      settings: {
        style: {
          rules: "thin lines",
          image: { file: "b-copy.png", sha256: imgA.sha256 },
        },
      },
    };
    const itemA = {
      ...packHeader("alpha-items"),
      settings: {
        props: {
          hat: { looksLike: "red hat", meaning: "a red hat" },
        },
      },
    };
    const itemB = {
      ...packHeader("beta-items"),
      settings: {
        props: {
          hat: { looksLike: "blue hat", meaning: "a blue hat" },
        },
      },
    };
    const studio = skeleton({
      packsFolder: folder,
      packs: [styleA, styleB, styleBSameWordsSameHash, itemA, itemB],
      archetypes: [
        {
          name: "style-ab",
          version: 1,
          about: "Disagreeing styles.",
          packs: ["alpha-style@1", "beta-style@1"],
        },
        {
          name: "style-ba",
          version: 1,
          about: "Disagreeing styles reversed.",
          packs: ["beta-style@1", "alpha-style@1"],
        },
        {
          name: "style-same",
          version: 1,
          about: "Identical styles with different file names.",
          packs: ["alpha-style@1", "beta-same@1"],
        },
        {
          name: "item-ab",
          version: 1,
          about: "Disagreeing unused item.",
          packs: ["alpha-style@1", "alpha-items@1", "beta-items@1"],
        },
        {
          name: "item-ba",
          version: 1,
          about: "Disagreeing unused item reversed.",
          packs: ["beta-items@1", "alpha-items@1", "alpha-style@1"],
        },
      ],
    });
    const concept = writeConcept(studio);
    const firstStyle = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      concept,
      "--archetype",
      "style-ab",
    ]);
    const secondStyle = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      concept,
      "--archetype",
      "style-ba",
    ]);
    expect(firstStyle.causeCode).toBe("DOMAIN_PACK_UNREADABLE");
    expect(firstStyle.message).toContain("alpha-style@1");
    expect(firstStyle.message).toContain("beta-style@1");
    expect(secondStyle.message.replace("style-ba", "style-ab")).toBe(
      firstStyle.message,
    );

    const same = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      concept,
      "--archetype",
      "style-same",
    ]);
    expect(same.causeCode).toBe("SUCCESS_UNCHANGED");

    const firstItem = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      concept,
      "--archetype",
      "item-ab",
    ]);
    const secondItem = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      concept,
      "--archetype",
      "item-ba",
    ]);
    expect(firstItem.causeCode).toBe("DOMAIN_PACK_UNREADABLE");
    expect(firstItem.message).toContain("alpha-items@1");
    expect(firstItem.message).toContain("beta-items@1");
    expect(firstItem.message).toContain("props");
    expect(firstItem.message).not.toContain("hat");
    expect(secondItem.message).toBe(firstItem.message);
  });

  test("refuses an unknown item in an Archetype and refuses items when no Archetype is picked", async () => {
    const studio = skeleton();
    const concept = writeConcept(studio, {
      ...madeUpConcept,
      items: { props: ["ghost-bucket"] },
    });
    expect(
      await studio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        concept,
        "--archetype",
        "beach-ink",
      ]),
    ).toMatchObject({
      causeCode: "DOMAIN_ITEM_INVALID",
      message: textWith("ghost-bucket"),
    });
    expect(
      await studio.run(["meme", "make", "plan", "--concept", concept]),
    ).toMatchObject({
      causeCode: "DOMAIN_ITEM_INVALID",
      message: textWith("ghost-bucket"),
    });
  });

  test("refuses missing, unreadable symlink, wrong-fingerprint and non-PNG reference images, and skips unused item images", async () => {
    const folder = testFolder("packs-images-");
    const good = makePng(10);
    const other = makePng(11);
    const notPng = new TextEncoder().encode("not a png at all");
    writeFileSync(join(folder, "style.png"), good.bytes);
    writeFileSync(join(folder, "wrong-hash.png"), other.bytes);
    writeFileSync(join(folder, "not-png.png"), notPng);
    symlinkSync(join(folder, "style.png"), join(folder, "link.png"));
    mkdirSync(join(folder, "dir.png"));
    const pack = {
      ...packHeader("img-check"),
      settings: {
        style: {
          rules: "clean lines",
          image: { file: "style.png", sha256: good.sha256 },
        },
        props: {
          missing: {
            looksLike: "missing prop",
            meaning: "missing",
            image: { file: "absent.png", sha256: good.sha256 },
          },
          linked: {
            looksLike: "linked prop",
            meaning: "symlink",
            image: { file: "link.png", sha256: good.sha256 },
          },
          wrong: {
            looksLike: "wrong hash prop",
            meaning: "wrong",
            image: { file: "wrong-hash.png", sha256: good.sha256 },
          },
          badpng: {
            looksLike: "not png prop",
            meaning: "not png",
            image: { file: "not-png.png", sha256: sha256Of(notPng) },
          },
        },
      },
    };
    const studio = skeleton({
      packsFolder: folder,
      packs: [pack],
      archetypes: [
        {
          name: "img-arch",
          version: 1,
          about: "Image refusal checks.",
          packs: ["img-check@1"],
        },
      ],
    });
    const unusedPath = writeConcept(studio, madeUpConcept);
    expect(
      await studio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        unusedPath,
        "--archetype",
        "img-arch",
      ]),
    ).toMatchObject({ causeCode: "SUCCESS_UNCHANGED" });

    for (const [prop, expectedCause] of [
      ["missing", "is missing"],
      ["linked", "is unreadable"],
      ["wrong", "has a different fingerprint"],
      ["badpng", "is not a PNG"],
    ] as const) {
      const conceptPath = writeConcept(studio, {
        ...madeUpConcept,
        items: { props: [prop] },
      });
      const refused = await studio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        conceptPath,
        "--archetype",
        "img-arch",
      ]);
      expect(refused.causeCode).toBe("DOMAIN_PACK_UNREADABLE");
      expect(refused.message).toContain("img-check@1");
      expect(refused.message).toContain(prop);
      expect(refused.message).toContain(expectedCause);
    }
  });
});
