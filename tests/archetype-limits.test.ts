import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256Of } from "../src/keep/rules.ts";
import { madeUpConcept, textWith, writeConcept } from "./support/meme.ts";
import { createPictureBytes } from "./support/picture-bytes.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

function makePng(seed: number) {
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

describe("Archetype, Pack, image count and finished prompt boundaries", () => {
  test("accepts exactly 4 reference images and refuses 5", async () => {
    const folder = testFolder("packs-limit-4-");
    const imgs = [1, 2, 3, 4, 5].map((seed) => makePng(seed + 20));
    imgs.forEach((img, index) => {
      writeFileSync(join(folder, `img-${String(index)}.png`), img.bytes);
    });
    const pack = {
      ...packHeader("four-limit"),
      settings: {
        style: {
          rules: "plain style",
          image: { file: "img-0.png", sha256: imgs[0]?.sha256 },
        },
        props: {
          p1: {
            looksLike: "prop 1",
            meaning: "m1",
            image: { file: "img-1.png", sha256: imgs[1]?.sha256 },
          },
          p2: {
            looksLike: "prop 2",
            meaning: "m2",
            image: { file: "img-2.png", sha256: imgs[2]?.sha256 },
          },
          p3: {
            looksLike: "prop 3",
            meaning: "m3",
            image: { file: "img-3.png", sha256: imgs[3]?.sha256 },
          },
          p4: {
            looksLike: "prop 4",
            meaning: "m4",
            image: { file: "img-4.png", sha256: imgs[4]?.sha256 },
          },
        },
      },
    };
    const studio = skeleton({
      packsFolder: folder,
      packs: [pack],
      archetypes: [
        {
          name: "limit-arch",
          version: 1,
          about: "Four image limit.",
          packs: ["four-limit@1"],
        },
      ],
    });
    const fourPath = writeConcept(studio, {
      ...madeUpConcept,
      items: { props: ["p1", "p2", "p3"] },
    });
    expect(
      await studio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        fourPath,
        "--archetype",
        "limit-arch",
      ]),
    ).toMatchObject({ causeCode: "SUCCESS_UNCHANGED" });

    const fivePath = writeConcept(studio, {
      ...madeUpConcept,
      items: { props: ["p1", "p2", "p3", "p4"] },
    });
    expect(
      await studio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        fivePath,
        "--archetype",
        "limit-arch",
      ]),
    ).toMatchObject({
      causeCode: "DOMAIN_ITEM_INVALID",
      message: textWith("5 reference images"),
    });
  });

  test("accepts a finished prompt of exactly 2000 characters and refuses 2001 with both numbers", async () => {
    const studio = skeleton();
    const styleLine =
      "\nStyle: thin black ink lines, flat pale colours, cream background. Image 1 shows this style.";
    const exactScene = "a".repeat(2000 - styleLine.length);
    const exactPath = writeConcept(studio, {
      ...madeUpConcept,
      scene: exactScene,
    });
    const ok = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      exactPath,
      "--archetype",
      "beach-ink",
    ]);
    expect(ok.causeCode).toBe("SUCCESS_UNCHANGED");
    expect(String(Reflect.get(Object(ok.data), "finishedPrompt")).length).toBe(
      2000,
    );

    const tooLongPath = writeConcept(studio, {
      ...madeUpConcept,
      scene: `${exactScene}b`,
    });
    const refused = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      tooLongPath,
      "--archetype",
      "beach-ink",
    ]);
    expect(refused.causeCode).toBe("DOMAIN_ITEM_INVALID");
    expect(refused.message).toContain("2001");
    expect(refused.message).toContain("2000");
  });

  test("enforces text length limits on both sides, one-line control checks, and strict unknown fields", async () => {
    const folder = testFolder("packs-text-limits-");
    const img = makePng(50);
    writeFileSync(join(folder, "s.png"), img.bytes);
    const makePack = (overrides: {
      readonly rules?: string;
      readonly looksLike?: string;
      readonly meaning?: string;
      readonly file?: string;
      readonly extraStyle?: boolean;
      readonly extraItem?: boolean;
      readonly extraImage?: boolean;
    }) => ({
      ...packHeader("text-pack"),
      settings: {
        style: {
          rules: overrides.rules ?? "a".repeat(500),
          image: {
            file: overrides.file ?? "s.png",
            sha256: img.sha256,
            ...(overrides.extraImage ? { extra: 1 } : {}),
          },
          ...(overrides.extraStyle ? { extra: 1 } : {}),
        },
        characters: {
          crab: {
            looksLike: overrides.looksLike ?? "b".repeat(200),
            meaning: overrides.meaning ?? "c".repeat(200),
            ...(overrides.extraItem ? { extra: 1 } : {}),
          },
        },
      },
    });
    const makeArch = (about = "d".repeat(200), extra = false) => ({
      name: "text-arch",
      version: 1,
      about,
      packs: ["text-pack@1"],
      ...(extra ? { extra: 1 } : {}),
    });

    const atLimit = skeleton({
      packsFolder: folder,
      packs: [makePack({})],
      archetypes: [makeArch()],
    });
    const concept = writeConcept(atLimit);
    expect(
      await atLimit.run([
        "meme",
        "make",
        "plan",
        "--concept",
        concept,
        "--archetype",
        "text-arch",
      ]),
    ).toMatchObject({ causeCode: "SUCCESS_UNCHANGED" });

    for (const badPack of [
      makePack({ rules: "a".repeat(501) }),
      makePack({ rules: "line1\nline2" }),
      makePack({ looksLike: "b".repeat(201) }),
      makePack({ looksLike: "bad\tchar" }),
      makePack({ meaning: "c".repeat(201) }),
      makePack({ file: "Bad.png" }),
      makePack({ file: "../s.png" }),
      makePack({ file: "s.jpg" }),
      makePack({ extraStyle: true }),
      makePack({ extraItem: true }),
      makePack({ extraImage: true }),
    ]) {
      const s = skeleton({
        packsFolder: folder,
        packs: [badPack],
        archetypes: [makeArch()],
      });
      const c = writeConcept(s);
      expect(
        await s.run([
          "meme",
          "make",
          "plan",
          "--concept",
          c,
          "--archetype",
          "text-arch",
        ]),
      ).toMatchObject({ causeCode: "DOMAIN_PACK_UNREADABLE" });
    }

    for (const badArch of [
      makeArch("d".repeat(201)),
      makeArch("line1\nline2"),
      makeArch("valid about", true),
    ]) {
      const s = skeleton({
        packsFolder: folder,
        packs: [makePack({})],
        archetypes: [badArch],
      });
      const c = writeConcept(s);
      expect(
        await s.run([
          "meme",
          "make",
          "plan",
          "--concept",
          c,
          "--archetype",
          "text-arch",
        ]),
      ).toMatchObject({ causeCode: "DOMAIN_ARCHETYPE_INVALID" });
    }
  });

  test("refuses a malformed Merge key or non-list in Concept items with the list name and short value", async () => {
    const studio = skeleton();
    const badKeyPath = writeConcept(studio, {
      ...madeUpConcept,
      items: { props: ["Bad_Key"] },
    });
    const badKey = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      badKeyPath,
    ]);
    expect(badKey.causeCode).toBe("DOMAIN_CONCEPT_UNREADABLE");
    expect(badKey.message).toContain(
      'invalid Merge key "Bad_Key" in items.props',
    );

    const longBad = "X".repeat(80);
    const longKeyPath = writeConcept(studio, {
      ...madeUpConcept,
      items: { characters: [longBad] },
    });
    const longKey = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      longKeyPath,
    ]);
    expect(longKey.causeCode).toBe("DOMAIN_CONCEPT_UNREADABLE");
    expect(longKey.message).toContain("in items.characters");
    expect(longKey.message).toContain('"XXXXXXXX');
    expect(longKey.message).not.toContain(longBad);

    const nonListPath = writeConcept(studio, {
      ...madeUpConcept,
      items: { places: "not-a-list" },
    });
    const nonList = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      nonListPath,
    ]);
    expect(nonList.causeCode).toBe("DOMAIN_CONCEPT_UNREADABLE");
    expect(nonList.message).toContain("items.places field that is not a list");
  });

  test("refuses a Concept scene or caption over 2000 characters with both its length and the limit, and accepts 2000", async () => {
    const studio = skeleton();
    const atLimitPath = writeConcept(studio, {
      ...madeUpConcept,
      caption: "c".repeat(2000),
      scene: "s".repeat(2000),
    });
    expect(
      await studio.run(["meme", "make", "plan", "--concept", atLimitPath]),
    ).toMatchObject({ causeCode: "SUCCESS_UNCHANGED" });

    const longScenePath = writeConcept(studio, {
      ...madeUpConcept,
      scene: "s".repeat(2001),
    });
    const longScene = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      longScenePath,
    ]);
    expect(longScene.causeCode).toBe("DOMAIN_CONCEPT_UNREADABLE");
    expect(longScene.message).toContain(
      "has a scene of 2001 characters, over the 2000 character limit",
    );

    const longCaptionPath = writeConcept(studio, {
      ...madeUpConcept,
      caption: "c".repeat(2005),
    });
    const longCaption = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      longCaptionPath,
    ]);
    expect(longCaption.causeCode).toBe("DOMAIN_CONCEPT_UNREADABLE");
    expect(longCaption.message).toContain(
      "has a caption of 2005 characters, over the 2000 character limit",
    );
  });
});
