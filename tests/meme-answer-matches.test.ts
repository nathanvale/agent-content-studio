import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { coverConcept, topperConcept } from "./support/answer-concepts.ts";
import { pictureFixture } from "./support/answer-pictures.ts";
import { FakeImageStudio } from "./support/fakes/image-studio.ts";
import {
  handInFlags,
  madeUpConcept,
  makeHandInStudio,
  planMeme,
  samplePng,
  textIn,
  textWith,
  writeConcept,
} from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";

function withHiddenWords(png: Uint8Array): Uint8Array {
  const typeAndWords = Buffer.from("tEXtNote\0made-up hidden words");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(typeAndWords.length - 4);
  const check = Buffer.alloc(4);
  check.writeUInt32BE(Bun.hash.crc32(typeAndWords));
  const end = png.length - 12;
  return Buffer.concat([
    png.subarray(0, end),
    length,
    typeAndWords,
    check,
    png.subarray(end),
  ]);
}

describe("A9: original is never accepted as the answer or as a Pack reference", () => {
  test("refuses handing in the original raw PNG and cleaned PNG, then allows a new picture with the same yes", async () => {
    const studio = makeHandInStudio();
    const originalBytes = pictureFixture("png", 42, "hidden camera tag");
    writeFileSync(join(studio.home, "sent.png"), originalBytes);

    const planned = await planMeme(
      studio,
      topperConcept("sent.png"),
      handInFlags,
    );
    const handInPath = textIn(planned.plan.data, "path");
    mkdirSync(join(studio.stateRoot, "hand-in"), { recursive: true });

    writeFileSync(handInPath, originalBytes);
    const sameRaw = await studio.run(planned.yes);
    expect(sameRaw.causeCode, sameRaw.message).toBe("DOMAIN_IMAGE_NOT_DRAWN");
    expect(
      existsSync(
        join(
          studio.stateRoot,
          "catalogue",
          "artifacts",
          `art-${planned.run}.json`,
        ),
      ),
    ).toBe(false);

    writeFileSync(handInPath, pictureFixture("png", 42));
    const sameCleaned = await studio.run(planned.yes);
    expect(sameCleaned.causeCode, sameCleaned.message).toBe(
      "DOMAIN_IMAGE_NOT_DRAWN",
    );
    expect(
      existsSync(
        join(
          studio.stateRoot,
          "catalogue",
          "artifacts",
          `art-${planned.run}.json`,
        ),
      ),
    ).toBe(false);

    writeFileSync(handInPath, samplePng(77));
    const different = await studio.run(planned.yes);
    expect(different.causeCode, different.message).toBe("SUCCESS_COMPLETED");
  });

  test("refuses when a Pack reference image equals the original at plan and at make", async () => {
    const studio = skeleton();
    const packPngPath = join(import.meta.dir, "../packs/ink-style.png");
    const packPngBytes = new Uint8Array(readFileSync(packPngPath));
    writeFileSync(join(studio.home, "ref.png"), packPngBytes);

    const path = writeConcept(studio, coverConcept("ref.png"));
    const atPlan = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      path,
      "--archetype",
      "beach-ink",
    ]);
    expect(atPlan).toMatchObject({
      causeCode: "DOMAIN_ORIGINAL_UNREADABLE",
      message: textWith('"ref.png"'),
    });

    writeFileSync(join(studio.home, "ref.png"), withHiddenWords(packPngBytes));
    const withWords = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      path,
      "--archetype",
      "beach-ink",
    ]);
    expect(withWords).toMatchObject({
      causeCode: "DOMAIN_ORIGINAL_UNREADABLE",
      message: textWith("matches a Pack reference image"),
    });

    writeFileSync(join(studio.home, "ref.png"), pictureFixture("png", 55));
    const validPlan = await planMeme(studio, coverConcept("ref.png"), [
      "--archetype",
      "beach-ink",
    ]);
    writeFileSync(join(studio.home, "ref.png"), packPngBytes);
    const atMake = await studio.run(validPlan.yes);
    expect(atMake).toMatchObject({
      causeCode: "DOMAIN_ORIGINAL_UNREADABLE",
      message: textWith('"ref.png"'),
    });
  });

  test("refuses when a drawing Studio returns the original raw PNG bytes", async () => {
    const originalBytes = pictureFixture("png", 61, "raw-only-chunk");
    const fake = new FakeImageStudio();
    const returned = {
      kind: "done" as const,
      form: "drawn" as const,
      image: originalBytes,
      sent: {
        caption: madeUpConcept.caption,
        prompt: madeUpConcept.scene,
        size: madeUpConcept.size,
        quality: "medium" as const,
        references: [],
      },
      usage: { usCents: 5, costFrom: "estimate" as const },
    };
    fake.draw = () => Promise.resolve(returned);
    fake.look = () => Promise.resolve(returned);
    const studio = skeleton({ imageStudio: fake });
    writeFileSync(join(studio.home, "raw.png"), originalBytes);
    const planned = await planMeme(studio, topperConcept("raw.png"));
    const refused = await studio.run(planned.yes);
    expect(refused.causeCode, refused.message).toBe("DOMAIN_IMAGE_NOT_DRAWN");
    expect(refused.message).toContain('"raw.png"');
    expect(refused.message).toContain("The request was sent.");
    expect(refused.message).toContain("It was paid for.");
    expect(refused.message).toContain("It cost about 5 US cents");
    expect(refused.message).toContain("meme make plan");
    expect(refused.message).not.toContain("not paid");
    expect(refused.message).not.toContain("not sent");
    expect(
      existsSync(
        join(
          studio.stateRoot,
          "catalogue",
          "artifacts",
          `art-${planned.run}.json`,
        ),
      ),
    ).toBe(false);
  });
});
