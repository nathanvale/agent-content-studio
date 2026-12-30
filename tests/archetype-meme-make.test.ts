import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import beachDayPack from "../packs/beach-day@1.json" with { type: "json" };
import inkStylePack from "../packs/ink-style@1.json" with { type: "json" };
import { RunKey } from "../src/artifact/rules.ts";
import { builtInPacks } from "../src/commands/settings.ts";
import { planSha256Of, requestFor } from "../src/concept/rules.ts";
import { DriveKeep } from "../src/drive/keep.ts";
import { keepCopyFor, sha256Of } from "../src/keep/rules.ts";
import { RecordedDrive, keepFolder } from "./support/fakes/drive.ts";
import { createPictureBytes } from "./support/picture-bytes.ts";
import { skeleton } from "./support/skeleton.ts";
import {
  planMeme,
  planPromoteMeme,
  setTestSpendingCap,
  textIn,
} from "./support/meme.ts";
import { testFolder } from "./support/test-folder.ts";

const packsDir = resolve(import.meta.dir, "../packs");

function fieldIn(value: unknown, key: string): unknown {
  return Reflect.get(Object(value), key);
}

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

describe("generated property test: Pack order and item order/repeats never change the Plan", () => {
  test("every Pack ordering and Concept item ordering or duplication gives the same Plan apart from Run key", async () => {
    const packOrders: readonly (readonly string[])[] = [
      ["ink-style@1", "beach-day@1"],
      ["beach-day@1", "ink-style@1"],
      ["ink-style@1", "beach-day@1", "ink-style@1"],
      ["beach-day@1", "beach-day@1", "ink-style@1"],
    ];
    const itemVariants = [
      {
        characters: ["crab"],
        props: ["beach-umbrella", "sandcastle-bucket"],
        places: ["low-tide-beach"],
      },
      {
        characters: ["crab", "crab"],
        props: ["sandcastle-bucket", "beach-umbrella", "beach-umbrella"],
        places: ["low-tide-beach", "low-tide-beach"],
      },
      {
        characters: ["crab"],
        props: ["sandcastle-bucket", "beach-umbrella"],
        places: ["low-tide-beach"],
      },
    ];
    let baseline: unknown = null;
    for (const packs of packOrders) {
      for (const items of itemVariants) {
        const studio = skeleton({
          archetypes: [
            {
              name: "beach-ink",
              version: 1,
              about: "Order invariance test.",
              packs,
            },
          ],
          packs: builtInPacks,
        });
        const { plan } = await planMeme(studio, { ...beachConcept, items }, [
          "--archetype",
          "beach-ink",
        ]);
        const requestValue = fieldIn(plan.data, "request");
        const normalized = {
          caption: fieldIn(plan.data, "caption"),
          scene: fieldIn(plan.data, "scene"),
          finishedPrompt: fieldIn(plan.data, "finishedPrompt"),
          size: fieldIn(plan.data, "size"),
          quality: fieldIn(plan.data, "quality"),
          archetypes: fieldIn(plan.data, "archetypes"),
          packs: fieldIn(plan.data, "packs"),
          style: fieldIn(plan.data, "style"),
          items: fieldIn(plan.data, "items"),
          references: fieldIn(plan.data, "references"),
          requestWithoutRun: {
            ...(typeof requestValue === "object" && requestValue !== null
              ? Object.fromEntries(Object.entries(requestValue))
              : {}),
            run: "RUN",
          },
        };
        if (baseline === null) baseline = normalized;
        else expect<unknown>(normalized).toEqual(baseline);
      }
    }
    expect(baseline).not.toBeNull();
  });
});

describe("changing any one input after the Plan invalidates --yes before any Run or Studio call", () => {
  test("Concept words, Concept item, Archetype, style Pack, content Pack, and image bytes/SHA-256 each invalidate --yes", async () => {
    const folder = testFolder("yes-invalidation-");
    const imgStyle = createPictureBytes({
      width: 8,
      height: 8,
      colorType: 2,
      bitDepth: 8,
      interlace: 0,
      seed: 1,
    });
    const imgStyle2 = createPictureBytes({
      width: 8,
      height: 8,
      colorType: 2,
      bitDepth: 8,
      interlace: 0,
      seed: 2,
    });
    const imgProp = createPictureBytes({
      width: 8,
      height: 8,
      colorType: 2,
      bitDepth: 8,
      interlace: 0,
      seed: 3,
    });
    writeFileSync(join(folder, "style.png"), imgStyle);
    writeFileSync(join(folder, "umbrella.png"), imgProp);
    const baseStylePack = {
      $schema: "urn:agent-content-studio:pack-format:1",
      packFormat: 1,
      name: "ink-style",
      version: 1,
      settings: {
        style: {
          rules: "thin black ink lines",
          image: { file: "style.png", sha256: sha256Of(imgStyle) },
        },
      },
    };
    const baseContentPack = {
      $schema: "urn:agent-content-studio:pack-format:1",
      packFormat: 1,
      name: "beach-day",
      version: 1,
      settings: {
        characters: {
          crab: { looksLike: "small red crab", meaning: "a crab" },
        },
        props: {
          umbrella: {
            looksLike: "striped umbrella",
            meaning: "shade",
            image: { file: "umbrella.png", sha256: sha256Of(imgProp) },
          },
          bucket: { looksLike: "yellow bucket", meaning: "sand" },
        },
      },
    };
    const baseArchetype = {
      name: "beach-ink",
      version: 1,
      about: "Base archetype.",
      packs: ["ink-style@1", "beach-day@1"],
    };
    const baseConcept = {
      caption: "Low tide, high hopes",
      scene: "A crab holds an umbrella.",
      size: "1024x1536",
      items: { characters: ["crab"], props: ["umbrella"] },
    };

    const original = skeleton({
      packsFolder: folder,
      packs: [baseStylePack, baseContentPack],
      archetypes: [baseArchetype],
    });
    const { yes, path } = await planMeme(original, baseConcept, [
      "--archetype",
      "beach-ink",
    ]);

    const mutations: readonly {
      readonly label: string;
      readonly concept?: unknown;
      readonly packs?: readonly unknown[];
      readonly archetypes?: readonly unknown[];
      readonly writeStyle2?: boolean;
    }[] = [
      {
        label: "Concept scene",
        concept: { ...baseConcept, scene: "A crab holds two umbrellas." },
      },
      {
        label: "Concept item",
        concept: {
          ...baseConcept,
          items: { characters: ["crab"], props: ["umbrella", "bucket"] },
        },
      },
      {
        label: "Archetype version",
        archetypes: [{ ...baseArchetype, version: 2 }],
      },
      {
        label: "style Pack",
        packs: [
          {
            ...baseStylePack,
            settings: {
              style: {
                rules: "bold black ink lines",
                image: { file: "style.png", sha256: sha256Of(imgStyle) },
              },
            },
          },
          baseContentPack,
        ],
      },
      {
        label: "content Pack",
        packs: [
          baseStylePack,
          {
            ...baseContentPack,
            settings: {
              ...baseContentPack.settings,
              characters: {
                crab: { looksLike: "big red crab", meaning: "a crab" },
              },
            },
          },
        ],
      },
      {
        label: "item meaning only",
        packs: [
          baseStylePack,
          {
            ...baseContentPack,
            settings: {
              ...baseContentPack.settings,
              characters: {
                crab: {
                  looksLike: "small red crab",
                  meaning: "a different crab meaning",
                },
              },
            },
          },
        ],
      },
      {
        label: "image and its SHA-256",
        writeStyle2: true,
        packs: [
          {
            ...baseStylePack,
            settings: {
              style: {
                rules: "thin black ink lines",
                image: { file: "style.png", sha256: sha256Of(imgStyle2) },
              },
            },
          },
          baseContentPack,
        ],
      },
    ];

    for (const mutation of mutations) {
      const mutFolder = testFolder("yes-mut-");
      writeFileSync(
        join(mutFolder, "style.png"),
        mutation.writeStyle2 ? imgStyle2 : imgStyle,
      );
      writeFileSync(join(mutFolder, "umbrella.png"), imgProp);
      const changed = skeleton({
        packsFolder: mutFolder,
        packs: mutation.packs ?? [baseStylePack, baseContentPack],
        archetypes: mutation.archetypes ?? [baseArchetype],
      });
      writeFileSync(path, JSON.stringify(mutation.concept ?? baseConcept));
      const refused = await changed.run(yes);
      expect(refused.causeCode, mutation.label).toBe("DOMAIN_YES_MISMATCH");
      expect(existsSync(changed.stateRoot), mutation.label).toBe(false);
      expect(changed.fakes.imageStudio.calls, mutation.label).toEqual([]);
    }
  });

  test("planSha256Of changes when only items changes", () => {
    const run = RunKey.parse("run-2026-04-01-99");
    if (!run.ok) throw new Error(run.cause);
    const concept = {
      ...beachConcept,
      why: null,
      joke: null,
      answers: null,
    };
    const request = requestFor(run.value, concept, beachConcept.scene, []);
    const studio = { kind: "studio" as const, studio: "fake-image-studio" };
    const shared = {
      archetypes: [{ name: "beach-ink", version: 1 }] as const,
      packs: [{ reference: "beach-day@1" as const, sha256: "a".repeat(64) }],
    };
    const first = planSha256Of(request, studio, {
      ...shared,
      items: [{ list: "characters", key: "crab", looksLike: "small red crab" }],
    });
    const second = planSha256Of(request, studio, {
      ...shared,
      items: [
        { list: "characters", key: "crab", looksLike: "large blue crab" },
      ],
    });
    expect(first).not.toBe(second);
  });
});

describe("drawing Studio receives the exact Plan request, and promote uses saved reference images even after Packs change", () => {
  test("drawing Studio request matches Plan, and promote succeeds with saved images after Packs and packsFolder disappear", async () => {
    const studio = skeleton();
    await setTestSpendingCap(studio.stateRoot);
    const { plan, run, yes } = await planMeme(studio, beachConcept, [
      "--archetype",
      "beach-ink",
    ]);
    const made = await studio.run(yes);
    expect(made.causeCode).toBe("SUCCESS_COMPLETED");

    const [sent] = studio.fakes.imageStudio.sent;
    const inkBytes = new Uint8Array(
      readFileSync(join(packsDir, "ink-style.png")),
    );
    const umbrellaBytes = new Uint8Array(
      readFileSync(join(packsDir, "beach-umbrella.png")),
    );
    expect(sent?.caption).toBe(beachConcept.caption);
    expect(sent?.prompt).toBe(textIn(plan.data, "finishedPrompt"));
    expect(sent?.size).toBe("1024x1536");
    expect(sent?.quality).toBe("medium");
    expect(sent?.references).toEqual([
      {
        role: "style",
        sha256: inkStylePack.settings.style.image.sha256,
        bytes: inkBytes,
      },
      {
        role: "prop",
        sha256: beachDayPack.settings.props["beach-umbrella"].image.sha256,
        bytes: umbrellaBytes,
      },
    ]);

    const afterPackChange = skeleton({
      stateFolder: studio.stateRoot,
      packs: [],
      archetypes: [],
      packsFolder: join(studio.home, "removed-packs"),
    });
    const artifact = `art-${run}`;
    const promotePlan = await planPromoteMeme(afterPackChange, artifact);
    expect(promotePlan.plan.data).toMatchObject({
      references: [
        {
          role: "style",
          sha256: inkStylePack.settings.style.image.sha256,
          path: join(
            studio.stateRoot,
            "catalogue",
            "artifacts",
            `${artifact}.reference.1.png`,
          ),
        },
        {
          role: "prop",
          sha256: beachDayPack.settings.props["beach-umbrella"].image.sha256,
          path: join(
            studio.stateRoot,
            "catalogue",
            "artifacts",
            `${artifact}.reference.2.png`,
          ),
        },
      ],
    });
    const promoted = await afterPackChange.run(promotePlan.yes);
    expect(promoted.causeCode).toBe("SUCCESS_COMPLETED");
    const [copy] = afterPackChange.fakes.keep.puts;
    const files = new Map(
      copy?.files.map((file) => [file.path, file.bytes] as const),
    );
    expect(files.get("data/references/1.png")).toEqual(inkBytes);
    expect(files.get("data/references/2.png")).toEqual(umbrellaBytes);
  });

  test("refuses promote when a saved reference image is changed or deleted after the promote Plan, keeping nothing and leaving a Preview", async () => {
    const studio = skeleton();
    await setTestSpendingCap(studio.stateRoot);
    const { run, yes } = await planMeme(studio, beachConcept, [
      "--archetype",
      "beach-ink",
    ]);
    expect((await studio.run(yes)).causeCode).toBe("SUCCESS_COMPLETED");
    const artifact = `art-${run}`;
    const promotePlan = await planPromoteMeme(studio, artifact);
    const artifactsDir = join(studio.stateRoot, "catalogue", "artifacts");
    const ref1Path = join(artifactsDir, `${artifact}.reference.1.png`);
    const ref2Path = join(artifactsDir, `${artifact}.reference.2.png`);
    const recordPath = join(artifactsDir, `${artifact}.json`);
    const originalRef1 = readFileSync(ref1Path);

    writeFileSync(ref1Path, new TextEncoder().encode("tampered-bytes"));
    const tampered = await studio.run(promotePlan.yes);
    expect(tampered.causeCode).toBe("DOMAIN_STATE_UNREADABLE");
    expect(tampered.message).toContain("reference image");
    expect(studio.fakes.keep.puts.length).toBe(0);
    expect(JSON.parse(readFileSync(recordPath, "utf8"))).toMatchObject({
      stage: "preview",
      kept: null,
    });

    writeFileSync(ref1Path, originalRef1);
    unlinkSync(ref2Path);
    const deleted = await studio.run(promotePlan.yes);
    expect(deleted.causeCode).toBe("DOMAIN_STATE_UNREADABLE");
    expect(deleted.message).toContain("reference image");
    expect(studio.fakes.keep.puts.length).toBe(0);
    expect(JSON.parse(readFileSync(recordPath, "utf8"))).toMatchObject({
      stage: "preview",
      kept: null,
    });
  });

  test("DriveKeep uploads nested data/references/1.png and data/references/2.png through fake gog", async () => {
    const drive = new RecordedDrive();
    const inkBytes = new Uint8Array(
      readFileSync(join(packsDir, "ink-style.png")),
    );
    const umbrellaBytes = new Uint8Array(
      readFileSync(join(packsDir, "beach-umbrella.png")),
    );
    const keep = new DriveKeep({
      folder: keepFolder,
      account: { ok: true, value: "made-up@example.test" },
      gog: drive.gog,
      write: drive.write,
      stage: drive.stage,
    });
    const copy = keepCopyFor({
      kind: "meme-image",
      artifact: "art-run-drive",
      bytes: inkBytes,
      sourceText: JSON.stringify(beachConcept),
      provenance: { kind: "handed-in", conceptSha256: "a".repeat(64) },
      extraFiles: [
        { path: "data/references/1.png", bytes: inkBytes },
        { path: "data/references/2.png", bytes: umbrellaBytes },
      ],
    });
    const kept = await keep.put(copy);
    expect(kept.contentHash).toBe(copy.contentHash);
    expect(await keep.find(copy)).toEqual(kept);
    const entries = [...drive.entries.values()];
    const bag = entries.find(
      (entry) => entry.folder && entry.name === copy.contentHash,
    );
    const dataFolder = entries.find(
      (entry) =>
        entry.folder && entry.name === "data" && entry.parent === bag?.id,
    );
    const referencesFolder = entries.find(
      (entry) =>
        entry.folder &&
        entry.name === "references" &&
        entry.parent === dataFolder?.id,
    );
    const uploaded = entries
      .filter((entry) => !entry.folder && entry.parent === referencesFolder?.id)
      .map((entry) => entry.name)
      .toSorted();
    expect(uploaded).toEqual(["1.png", "2.png"]);
  });
});
