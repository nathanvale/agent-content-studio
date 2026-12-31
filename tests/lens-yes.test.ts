import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import dryWitPack from "../packs/dry-wit@1.json" with { type: "json" };
import punPack from "../packs/pun@1.json" with { type: "json" };
import { RunKey } from "../src/artifact/rules.ts";
import { resolveMemePlan } from "../src/commands/meme-archetype.ts";
import { builtInArchetypes, builtInPacks } from "../src/commands/settings.ts";
import { planSha256Of, requestFor } from "../src/concept/rules.ts";
import { HandedInImageStudio } from "../src/handed-in/image-studio.ts";
import { sha256Of } from "../src/keep/rules.ts";
import { readBytes } from "../src/shared/read-bytes.ts";
import {
  madeUpConcept,
  planMeme,
  planPromoteMeme,
  setTestSpendingCap,
  textIn,
  writeConcept,
} from "./support/meme.ts";
import { createPictureBytes } from "./support/picture-bytes.ts";
import { skeleton } from "./support/skeleton.ts";

const punConcept = {
  caption: "The picnic had too much sun. It was toast.",
  scene: "A slice of toast lies on a beach towel wearing sunglasses.",
  size: "1024x1536",
  why: "It was toast means finished and also a real slice of toast.",
  items: { characters: ["crab"], props: ["beach-umbrella"] },
  joke: {
    claims: "The picnic was ruined by the heat.",
    shows: "An actual slice of toast sunbathing on a towel.",
    target: ["situation"],
    benign: "Nothing is hurt except an overly sunny picnic.",
    wordplay: {
      phrase: "It was toast",
      obvious: "the picnic was finished",
      surprise: "a real slice of toast",
    },
  },
} as const;

describe("Yes fingerprints, mutation refusals, explanation-last order, and legacy records", () => {
  test("base-commit literal fingerprints for memes with no Lens are byte-for-byte unchanged", () => {
    const run1 = RunKey.parse("run-base-plain");
    if (!run1.ok) throw new Error(run1.cause);
    const plainFp = planSha256Of(
      requestFor(
        run1.value,
        {
          ...madeUpConcept,
          why: null,
          joke: null,
          answers: null,
          items: { characters: [], props: [], places: [] },
        },
        madeUpConcept.scene,
        [],
      ),
      { kind: "studio", studio: "fake-image-studio" },
      {
        archetypes: [{ name: "meme-image", version: 1 }],
        packs: [],
        items: [],
      },
    );
    expect(plainFp).toBe(
      "319853dcfa5abb96557fde93bf2dc3d8fbea122d2be04c6c2b8d0663d08f5039",
    );

    const run2 = RunKey.parse("run-base-beach");
    if (!run2.ok) throw new Error(run2.cause);
    const beachConcept = {
      caption: "Low tide, high hopes",
      scene: "A crab holds an umbrella on a wide beach.",
      size: "1024x1536" as const,
      why: null,
      joke: null,
      answers: null,
      items: {
        characters: ["crab"],
        props: ["beach-umbrella"],
        places: [],
      },
    };
    const planned = resolveMemePlan(
      {
        archetypes: builtInArchetypes,
        packs: builtInPacks,
        packsFolder: resolve(import.meta.dir, "../packs"),
        privatePacks: null,
        folderProblem: null,
      },
      run2.value,
      beachConcept,
      ["beach-ink"],
    );
    if (!planned.ok) throw new Error(planned.message);
    const beachFp = planSha256Of(
      planned.request,
      { kind: "studio", studio: "fake-image-studio" },
      {
        archetypes: planned.composed.settings.archetypes,
        packs: planned.composed.settings.packs,
        items: planned.composed.items,
        joke: beachConcept.joke,
      },
    );
    expect(beachFp).toBe(
      "25724e0f50aa29df354e0d913effb0bafb9fdc09ded172658213423516ca43fb",
    );
  });

  test("changing caption, claims, target, Lens rule, or one Archetype after Plan refuses old yes with no Run record and zero Studio calls", async () => {
    const base = skeleton();
    const { yes } = await planMeme(base, punConcept, [
      "--archetype",
      "dry-pun",
      "--archetype",
      "beach-ink",
    ]);

    const mutations: readonly {
      readonly label: string;
      readonly concept?: unknown;
      readonly packs?: readonly unknown[];
      readonly argv?: readonly string[];
    }[] = [
      {
        label: "changed caption",
        concept: {
          ...punConcept,
          caption: "Too much sun. It was toast.",
        },
      },
      {
        label: "changed claims",
        concept: {
          ...punConcept,
          joke: { ...punConcept.joke, claims: "Different claim." },
        },
      },
      {
        label: "changed target",
        concept: {
          ...punConcept,
          joke: { ...punConcept.joke, target: ["both"] },
        },
      },
      {
        label: "changed Lens rule",
        packs: builtInPacks.map((pack) =>
          pack === dryWitPack
            ? {
                ...dryWitPack,
                settings: {
                  lens: {
                    ...dryWitPack.settings.lens,
                    rules: ["A changed dry wit rule."],
                  },
                },
              }
            : pack,
        ),
      },
      {
        label: "changed one Archetype",
        argv: yes.map((arg) => (arg === "beach-ink" ? "beach-paper" : arg)),
      },
    ];

    for (const mutation of mutations) {
      const changed = skeleton({
        packs: mutation.packs ?? builtInPacks,
      });
      const conceptPath = writeConcept(changed, mutation.concept ?? punConcept);
      const argv = (mutation.argv ?? yes).map((arg) =>
        arg.endsWith("concept.json") ? conceptPath : arg,
      );
      const refused = await changed.run(argv);
      expect(refused.causeCode, mutation.label).toBe("DOMAIN_YES_MISMATCH");
      expect(existsSync(changed.stateRoot), mutation.label).toBe(false);
      expect(changed.fakes.imageStudio.calls, mutation.label).toEqual([]);
    }

    const whyOnly = skeleton();
    await setTestSpendingCap(whyOnly.stateRoot);
    const whyPath = writeConcept(whyOnly, {
      ...punConcept,
      why: "A completely different why note.",
    });
    const whyArgv = yes.map((arg) =>
      arg.endsWith("concept.json") ? whyPath : arg,
    );
    expect(await whyOnly.run(whyArgv)).toMatchObject({
      causeCode: "SUCCESS_COMPLETED",
    });
  });

  test("explanation-last key order in drawing Plan, hand-in Plan, and artifact promote plan", async () => {
    const keysOf = (value: unknown): readonly string[] =>
      typeof value === "object" && value !== null ? Object.keys(value) : [];
    const drawStudio = skeleton();
    const drawPlanned = await planMeme(drawStudio, punConcept, [
      "--archetype",
      "dry-pun",
      "--archetype",
      "beach-ink",
    ]);
    const drawKeys = keysOf(drawPlanned.plan.data);
    expect(drawKeys.indexOf("caption")).toBeLessThan(drawKeys.indexOf("scene"));
    expect(drawKeys.indexOf("scene")).toBeLessThan(drawKeys.indexOf("joke"));
    expect(drawKeys.indexOf("items")).toBeLessThan(drawKeys.indexOf("joke"));
    expect(drawKeys.indexOf("joke")).toBeLessThan(drawKeys.indexOf("why"));

    const handInStudio = skeleton({
      imageStudioPort: (stateRoot) =>
        new HandedInImageStudio(join(stateRoot, "hand-in"), readBytes),
    });
    const handInPlanned = await planMeme(handInStudio, punConcept, [
      "--archetype",
      "dry-pun",
      "--archetype",
      "beach-ink",
      "--made-with",
      "a drawing app",
      "--source-type",
      "digitalCreation",
    ]);
    const handInKeys = keysOf(handInPlanned.plan.data);
    expect(handInKeys.indexOf("caption")).toBeLessThan(
      handInKeys.indexOf("scene"),
    );
    expect(handInKeys.indexOf("scene")).toBeLessThan(
      handInKeys.indexOf("joke"),
    );
    expect(handInKeys.indexOf("items")).toBeLessThan(
      handInKeys.indexOf("joke"),
    );
    expect(handInKeys.indexOf("joke")).toBeLessThan(handInKeys.indexOf("why"));

    await setTestSpendingCap(drawStudio.stateRoot);
    expect(await drawStudio.run(drawPlanned.yes)).toMatchObject({
      causeCode: "SUCCESS_COMPLETED",
    });
    const promotePlanned = await planPromoteMeme(
      drawStudio,
      `art-${drawPlanned.run}`,
    );
    const promoteKeys = keysOf(promotePlanned.plan.data);
    expect(promoteKeys.indexOf("caption")).toBeLessThan(
      promoteKeys.indexOf("scene"),
    );
    expect(promoteKeys.indexOf("scene")).toBeLessThan(
      promoteKeys.indexOf("joke"),
    );
    expect(promoteKeys.indexOf("joke")).toBeLessThan(
      promoteKeys.indexOf("why"),
    );
  });

  test("literal pre-#66 meme record opens and can be promoted", async () => {
    const studio = skeleton();
    const catalogueDir = join(studio.stateRoot, "catalogue");
    mkdirSync(join(catalogueDir, "artifacts"), { recursive: true });
    mkdirSync(join(catalogueDir, "concepts"), { recursive: true });
    const conceptBytes = new TextEncoder().encode(
      JSON.stringify({
        caption: "Low tide, high hopes",
        scene: "A crab on a wide beach.",
        size: "1024x1536",
      }),
    );
    const imageBytes = createPictureBytes({
      width: 4,
      height: 4,
      colorType: 2,
      bitDepth: 8,
      interlace: 0,
      seed: 21,
    });
    const id = "art-run-pre-66";
    writeFileSync(join(catalogueDir, "concepts", `${id}.json`), conceptBytes);
    writeFileSync(
      join(catalogueDir, "artifacts", `${id}.preview.png`),
      imageBytes,
    );
    writeFileSync(
      join(catalogueDir, "artifacts", `${id}.json`),
      JSON.stringify({
        key: id,
        kind: "meme-image",
        stage: "preview",
        imageSha256: sha256Of(imageBytes),
        provenance: {
          kind: "handed-in",
          conceptSha256: sha256Of(conceptBytes),
          finishedPrompt: "A crab on a wide beach.",
          madeWith: "a drawing app",
          digitalSourceType: "digitalCreation",
          askedBy: "me",
          settings: {
            archetypes: [{ name: "meme-image", version: 1 }],
            packs: [],
            profile: null,
            values: [],
          },
          style: null,
          items: [],
          references: [],
        },
        kept: null,
      }),
    );
    const planned = await planPromoteMeme(studio, id);
    expect(planned.plan.data).toMatchObject({ joke: null, why: null });
    expect(await studio.run(planned.yes)).toMatchObject({
      causeCode: "SUCCESS_COMPLETED",
    });
  });

  test("Lens Packs never appear in finishedPrompt or image request", async () => {
    const studio = skeleton();
    const { plan } = await planMeme(studio, punConcept, [
      "--archetype",
      "dry-pun",
      "--archetype",
      "beach-ink",
    ]);
    const prompt = textIn(plan.data, "finishedPrompt");
    expect(prompt).not.toContain(punPack.settings.lens.source.book);
    expect(prompt).not.toContain(dryWitPack.settings.lens.source.book);
    expect(prompt).not.toContain("stubborn little beachgoer");
    expect(prompt).not.toContain("It was toast");
    expect(prompt).not.toContain(punConcept.caption);
  });
});
