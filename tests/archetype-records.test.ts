import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import beachDayPack from "../packs/beach-day@1.json" with { type: "json" };
import inkStylePack from "../packs/ink-style@1.json" with { type: "json" };
import { builtInArchetypes, builtInPacks } from "../src/commands/settings.ts";
import { HandedInImageStudio } from "../src/handed-in/image-studio.ts";
import { sha256Of } from "../src/keep/rules.ts";
import { readBytes } from "../src/shared/read-bytes.ts";
import { aSha256, planMeme, planPromoteMeme, textIn } from "./support/meme.ts";
import { createPictureBytes } from "./support/picture-bytes.ts";
import { skeleton } from "./support/skeleton.ts";

const beachConcept = {
  caption: "Low tide, high hopes",
  scene: "A crab holds an umbrella on a wide beach.",
  size: "1024x1536",
  items: {
    characters: ["crab"],
    props: ["sandcastle-bucket", "beach-umbrella"],
    places: ["low-tide-beach"],
  },
} as const;

function fieldIn(value: unknown, key: string): unknown {
  return Reflect.get(Object(value), key);
}

describe("compatibility with records from before this change and audio isolation", () => {
  test("audio is made and promoted while broken and duplicated meme Packs are loaded", async () => {
    const studio = skeleton({
      packs: [
        ...builtInPacks,
        {
          $schema: "urn:agent-content-studio:pack-format:1",
          packFormat: 1,
          name: "broken-meme",
          version: 1,
          settings: { style: { rules: 123 } },
        },
        beachDayPack,
      ],
      archetypes: builtInArchetypes,
    });
    expect(
      await studio.run([
        "artifact",
        "make",
        "--source",
        studio.note,
        "--run",
        "run-audio-iso",
      ]),
    ).toMatchObject({ causeCode: "SUCCESS_COMPLETED" });
    expect(
      await studio.run(["artifact", "promote", "art-run-audio-iso"]),
    ).toMatchObject({ causeCode: "SUCCESS_COMPLETED" });
  });

  test("literal pre-#87 audio, drawn meme, and handed-in meme records open, say not recorded, and promote", async () => {
    const studio = skeleton();
    const catalogueDir = join(studio.stateRoot, "catalogue");
    mkdirSync(join(catalogueDir, "artifacts"), { recursive: true });
    mkdirSync(join(catalogueDir, "concepts"), { recursive: true });

    const sourceText = "# Legacy note\n";
    const sourceBytes = new TextEncoder().encode(sourceText);
    const audioBytes = new TextEncoder().encode("legacy-audio");
    writeFileSync(
      join(catalogueDir, "artifacts", "art-run-old-audio.source.md"),
      sourceBytes,
    );
    writeFileSync(
      join(catalogueDir, "artifacts", "art-run-old-audio.preview.audio"),
      audioBytes,
    );
    writeFileSync(
      join(catalogueDir, "artifacts", "art-run-old-audio.json"),
      JSON.stringify({
        key: "art-run-old-audio",
        kind: "audio-overview",
        stage: "preview",
        jobKey: "job-old-1",
        audioSha256: sha256Of(audioBytes),
        provenance: {
          sourceName: "note.md",
          sourceSha256: sha256Of(sourceBytes),
          studio: "fake-studio",
          settings: {
            archetype: "audio-overview",
            packReferences: ["audio-overview@1"],
            profile: "draft",
            values: [],
          },
        },
        kept: null,
      }),
    );

    const oldAudioPlan = await studio.run([
      "artifact",
      "promote",
      "plan",
      "art-run-old-audio",
    ]);
    expect(oldAudioPlan.causeCode).toBe("SUCCESS_UNCHANGED");
    expect(oldAudioPlan.message).toContain("not recorded");
    expect(
      await studio.run(["artifact", "promote", "art-run-old-audio"]),
    ).toMatchObject({ causeCode: "SUCCESS_COMPLETED" });

    const legacyConceptBytes = new TextEncoder().encode(
      JSON.stringify({
        caption: "Old caption",
        scene: "Old scene",
        size: "1024x1536",
      }),
    );
    const legacyImageBytes = createPictureBytes({
      width: 4,
      height: 4,
      colorType: 2,
      bitDepth: 8,
      interlace: 0,
      seed: 9,
    });

    for (const [id, provenance] of [
      [
        "art-run-old-drawn",
        {
          kind: "drawn",
          conceptSha256: sha256Of(legacyConceptBytes),
          requestSha256: "b".repeat(64),
          sent: {
            caption: "Old caption",
            prompt: "Old scene",
            size: "1024x1536",
            quality: "medium",
          },
          studio: "fake-image-studio",
          askedBy: "me",
          costUsCents: 6.4,
          settings: {
            archetype: "meme-image",
            packReferences: [],
            profile: null,
            values: [],
          },
        },
      ],
      [
        "art-run-old-handin",
        {
          kind: "handed-in",
          conceptSha256: sha256Of(legacyConceptBytes),
          madeWith: "a drawing app",
          digitalSourceType: "digitalCreation",
          askedBy: "me",
          settings: {
            archetype: "meme-image",
            packReferences: [],
            profile: null,
            values: [],
          },
        },
      ],
    ] as const) {
      writeFileSync(
        join(catalogueDir, "concepts", `${id}.json`),
        legacyConceptBytes,
      );
      writeFileSync(
        join(catalogueDir, "artifacts", `${id}.preview.png`),
        legacyImageBytes,
      );
      writeFileSync(
        join(catalogueDir, "artifacts", `${id}.json`),
        JSON.stringify({
          key: id,
          kind: "meme-image",
          stage: "preview",
          imageSha256: sha256Of(legacyImageBytes),
          provenance,
          kept: null,
        }),
      );
      const planned = await planPromoteMeme(studio, id);
      expect(planned.plan.message).toContain("not recorded");
      expect(planned.plan.data).toMatchObject({
        settings: {
          archetypes: [{ name: "meme-image", version: null }],
          packs: [],
        },
      });
      expect(await studio.run(planned.yes)).toMatchObject({
        causeCode: "SUCCESS_COMPLETED",
      });
    }
  });

  test("handed-in Provenance holds finishedPrompt, style, items and references, and never says sent", async () => {
    const studio = skeleton({
      imageStudioPort: (stateRoot) =>
        new HandedInImageStudio(join(stateRoot, "hand-in"), readBytes),
    });
    const { plan, run, yes } = await planMeme(studio, beachConcept, [
      "--archetype",
      "beach-ink",
      "--made-with",
      "a drawing app",
      "--source-type",
      "digitalCreation",
    ]);
    const handInPath = textIn(plan.data, "path");
    mkdirSync(join(studio.stateRoot, "hand-in"), { recursive: true });
    writeFileSync(
      handInPath,
      createPictureBytes({
        width: 8,
        height: 8,
        colorType: 2,
        bitDepth: 8,
        interlace: 0,
        seed: 77,
      }),
    );
    expect((await studio.run(yes)).causeCode).toBe("SUCCESS_COMPLETED");
    const artifact = `art-${run}`;
    const promotePlan = await planPromoteMeme(studio, artifact);
    const provenance = fieldIn(promotePlan.plan.data, "provenance");
    expect(provenance).toMatchObject({
      kind: "handed-in",
      conceptSha256: aSha256,
      finishedPrompt: textIn(plan.data, "finishedPrompt"),
      madeWith: "a drawing app",
      digitalSourceType: "digitalCreation",
      style: {
        rules: "thin black ink lines, flat pale colours, cream background",
        imageSha256: inkStylePack.settings.style.image.sha256,
      },
      items: [
        {
          list: "characters",
          key: "crab",
          looksLike: "small red crab with one big claw",
        },
        {
          list: "props",
          key: "beach-umbrella",
          looksLike: "red and white striped beach umbrella",
        },
        {
          list: "props",
          key: "sandcastle-bucket",
          looksLike: "yellow bucket with a chipped rim",
        },
        {
          list: "places",
          key: "low-tide-beach",
          looksLike: "wide flat beach at low tide",
        },
      ],
      references: [
        { role: "style", sha256: inkStylePack.settings.style.image.sha256 },
        {
          role: "prop",
          sha256: beachDayPack.settings.props["beach-umbrella"].image.sha256,
        },
      ],
    });
    const provenanceKeys =
      typeof provenance === "object" && provenance !== null
        ? Object.keys(provenance)
        : [];
    expect(provenanceKeys).not.toContain("sent");
    expect(provenanceKeys).not.toContain("studio");
    expect(provenanceKeys).not.toContain("costUsCents");
  });
});
