import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import beachDayPack from "../packs/beach-day@1.json" with { type: "json" };
import dryWitPack from "../packs/dry-wit@1.json" with { type: "json" };
import inkStylePack from "../packs/ink-style@1.json" with { type: "json" };
import paperStylePack from "../packs/paper-style@1.json" with { type: "json" };
import punPack from "../packs/pun@1.json" with { type: "json" };
import { inspectArchetypes } from "../src/archetype/list.ts";
import { builtInArchetypes, builtInPacks } from "../src/commands/settings.ts";
import { parsePictureBytes } from "../src/shared/picture-bytes.ts";
import { keepCopyFor, sha256Of } from "../src/keep/rules.ts";
import { packSha256Of } from "../src/pack/rules.ts";
import { aSha256, planMeme } from "./support/meme.ts";
import { decodePictureBytes } from "./support/picture-bytes.ts";
import { skeleton } from "./support/skeleton.ts";

const packsDir = resolve(import.meta.dir, "../packs");
const allowedChunks = new Set(["IHDR", "PLTE", "tRNS", "IDAT", "IEND"]);

const ticketConcept = {
  caption: "Low tide, high hopes",
  scene: "A crab holds an umbrella on a wide beach.",
  size: "1024x1536",
  items: { characters: ["crab"], props: ["beach-umbrella"] },
} as const;

describe("built-in PNG assets and Keep copy compatibility", () => {
  test.each([
    ["ink-style.png", inkStylePack.settings.style.image.sha256],
    ["paper-style.png", paperStylePack.settings.style.image.sha256],
    [
      "beach-umbrella.png",
      beachDayPack.settings.props["beach-umbrella"].image.sha256,
    ],
  ])(
    "%s is under 100 KB, holds only allowed PNG chunks, and matches its Pack SHA-256",
    (file, expectedSha256) => {
      const bytes = new Uint8Array(readFileSync(join(packsDir, file)));
      expect(bytes.length).toBeGreaterThan(0);
      expect(bytes.length).toBeLessThan(100 * 1024);
      expect(sha256Of(bytes)).toBe(expectedSha256);
      expect(parsePictureBytes(bytes).ok).toBe(true);
      const header = new DataView(bytes.buffer, bytes.byteOffset);
      expect(header.getUint32(16)).toBe(1024);
      expect(header.getUint32(20)).toBe(1024);
      const decoded = decodePictureBytes(bytes);
      for (const chunk of decoded.chunks)
        expect(allowedChunks.has(chunk)).toBe(true);
      expect(decoded.chunks[0]).toBe("IHDR");
      expect(decoded.chunks[decoded.chunks.length - 1]).toBe("IEND");
    },
  );

  test("keepCopyFor with no extra files keeps the exact base commit bytes and contentHash", () => {
    const copy = keepCopyFor({
      kind: "meme-image",
      artifact: "art-run-base",
      bytes: new TextEncoder().encode("base-png-bytes"),
      sourceText: '{"caption":"c","scene":"s","size":"1024x1024"}',
      provenance: { kind: "handed-in", conceptSha256: "abc" },
    });
    expect(copy.contentHash).toBe(
      "b727e2915c11e93f35553395798b77583c46f9b946648ab95afe61bf351cd2a7",
    );
    expect(copy.name).toBe("art-run-base-b727e2915c11");
    expect(copy.files.map((file) => file.path)).toEqual([
      "bagit.txt",
      "data/image.png",
      "data/provenance.json",
      "data/concept.json",
      "manifest-sha256.txt",
    ]);
  });
});

describe("archetype list", () => {
  test("lists beach-ink and beach-paper with versions, Packs, style and items, leaving out Plain Archetypes and changing nothing", async () => {
    const studio = skeleton({
      packsFolder: join(packsDir, "does-not-exist"),
    });
    const listed = await studio.run(["archetype", "list"]);
    expect(listed).toMatchObject({
      causeCode: "SUCCESS_UNCHANGED",
      transactionState: "unchanged",
      effectClass: "inspect",
    });
    expect(existsSync(studio.stateRoot)).toBe(false);
    expect(listed.data).toEqual({
      archetypes: [
        {
          name: "beach-ink",
          version: 1,
          about: "Thin black ink lines and flat pale colours for beach scenes.",
          packs: [
            {
              reference: "beach-day@1",
              version: 1,
              sha256: packSha256Of(beachDayPack),
            },
            {
              reference: "ink-style@1",
              version: 1,
              sha256: packSha256Of(inkStylePack),
            },
          ],
          style: {
            rules: "thin black ink lines, flat pale colours, cream background",
            hasImage: true,
          },
          lenses: [],
          items: [
            {
              list: "characters",
              key: "crab",
              looksLike: "small red crab with one big claw",
              meaning: "a stubborn little beachgoer who keeps trying",
              hasImage: false,
            },
            {
              list: "props",
              key: "beach-umbrella",
              looksLike: "red and white striped beach umbrella",
              meaning: "shade and optimism on a sunny shore",
              hasImage: true,
            },
            {
              list: "props",
              key: "sandcastle-bucket",
              looksLike: "yellow bucket with a chipped rim",
              meaning: "ambitious plans built in sand",
              hasImage: false,
            },
            {
              list: "places",
              key: "low-tide-beach",
              looksLike: "wide flat beach at low tide",
              meaning: "an open stretch of wet sand with room to spare",
              hasImage: false,
            },
          ],
        },
        {
          name: "beach-paper",
          version: 1,
          about: "Cut paper shapes and soft shadows for beach scenes.",
          packs: [
            {
              reference: "beach-day@1",
              version: 1,
              sha256: packSha256Of(beachDayPack),
            },
            {
              reference: "paper-style@1",
              version: 1,
              sha256: packSha256Of(paperStylePack),
            },
          ],
          style: {
            rules: "cut paper shapes, soft shadows, sky blue background",
            hasImage: true,
          },
          lenses: [],
          items: [
            {
              list: "characters",
              key: "crab",
              looksLike: "small red crab with one big claw",
              meaning: "a stubborn little beachgoer who keeps trying",
              hasImage: false,
            },
            {
              list: "props",
              key: "beach-umbrella",
              looksLike: "red and white striped beach umbrella",
              meaning: "shade and optimism on a sunny shore",
              hasImage: true,
            },
            {
              list: "props",
              key: "sandcastle-bucket",
              looksLike: "yellow bucket with a chipped rim",
              meaning: "ambitious plans built in sand",
              hasImage: false,
            },
            {
              list: "places",
              key: "low-tide-beach",
              looksLike: "wide flat beach at low tide",
              meaning: "an open stretch of wet sand with room to spare",
              hasImage: false,
            },
          ],
        },
        {
          name: "dry-pun",
          version: 1,
          about: "Dry wit with one phrase that has two meanings.",
          packs: [
            {
              reference: "dry-wit@1",
              version: 1,
              sha256: packSha256Of(dryWitPack),
            },
            {
              reference: "pun@1",
              version: 1,
              sha256: packSha256Of(punPack),
            },
          ],
          style: null,
          lenses: [
            {
              slot: "delivery",
              pack: "dry-wit@1",
              book: "Baking with Kafka",
              author: "Tom Gauld",
            },
            {
              slot: "trick",
              pack: "pun@1",
              book: "The Phantom Tollbooth",
              author: "Norton Juster",
            },
          ],
          items: [],
        },
        {
          name: "dry-wit",
          version: 1,
          about: "Flat, mild words against a warm or absurd picture.",
          packs: [
            {
              reference: "dry-wit@1",
              version: 1,
              sha256: packSha256Of(dryWitPack),
            },
          ],
          style: null,
          lenses: [
            {
              slot: "delivery",
              pack: "dry-wit@1",
              book: "Baking with Kafka",
              author: "Tom Gauld",
            },
          ],
          items: [],
        },
      ],
      broken: [],
      brokenPacks: [],
      privateFolder: { status: "not-set" },
    });
  });

  test("lists valid Archetypes when one Archetype is broken, and reports the broken one with cause and repair", async () => {
    const studio = skeleton({
      archetypes: [
        ...builtInArchetypes,
        {
          name: "broken-beach",
          version: 1,
          about: "Missing its pack.",
          packs: ["missing-pack@1"],
        },
        {
          name: "meme-image",
          version: 1,
          about: "Plain Archetype must be omitted.",
          packs: [],
        },
      ],
      packs: builtInPacks,
    });
    const listed = await studio.run(["archetype", "list"]);
    expect(listed).toMatchObject({
      causeCode: "SUCCESS_UNCHANGED",
      data: {
        archetypes: [
          { name: "beach-ink" },
          { name: "beach-paper" },
          { name: "dry-pun" },
          { name: "dry-wit" },
        ],
        broken: [
          {
            name: "broken-beach",
            cause:
              "The broken-beach Archetype names Pack missing-pack@1, which no loaded Pack provides",
            repair:
              "Restore Pack missing-pack@1 in this release's packs folder.",
          },
        ],
      },
    });
  });

  test("inspectArchetypes sorts multiple broken Archetypes by name when given in reverse order", () => {
    const result = inspectArchetypes(
      [
        {
          name: "zebra-broken",
          version: 1,
          about: "Missing its pack.",
          packs: ["absent-z@1"],
        },
        {
          name: "alpha-broken",
          version: 1,
          about: "Missing its pack.",
          packs: ["absent-a@1"],
        },
      ],
      builtInPacks,
    );
    expect(result.archetypes).toEqual([]);
    expect(result.broken.map((entry) => entry.name)).toEqual([
      "alpha-broken",
      "zebra-broken",
    ]);
  });
});

describe("finished prompt and Plan output for built-in Archetypes", () => {
  test("beach-ink produces the exact finished prompt, references, and Plan fields from the spec", async () => {
    const studio = skeleton();
    const { plan, path, run, fingerprint } = await planMeme(
      studio,
      ticketConcept,
      ["--archetype", "beach-ink"],
    );
    const expectedPrompt = [
      "A crab holds an umbrella on a wide beach.",
      "Style: thin black ink lines, flat pale colours, cream background. Image 1 shows this style.",
      "Character: small red crab with one big claw.",
      "Prop: red and white striped beach umbrella. Image 2 shows it.",
    ].join("\n");
    expect<unknown>(plan.data).toEqual({
      run,
      caption: ticketConcept.caption,
      scene: ticketConcept.scene,
      finishedPrompt: expectedPrompt,
      size: "1024x1536",
      quality: "medium",
      archetypes: [{ name: "beach-ink", version: 1 }],
      packs: [
        {
          reference: "beach-day@1",
          version: 1,
          sha256: packSha256Of(beachDayPack),
        },
        {
          reference: "ink-style@1",
          version: 1,
          sha256: packSha256Of(inkStylePack),
        },
      ],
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
      ],
      references: [
        {
          role: "style",
          sha256: inkStylePack.settings.style.image.sha256,
          path: join(packsDir, "ink-style.png"),
        },
        {
          role: "prop",
          sha256: beachDayPack.settings.props["beach-umbrella"].image.sha256,
          path: join(packsDir, "beach-umbrella.png"),
        },
      ],
      joke: null,
      why: null,
      request: {
        run,
        caption: ticketConcept.caption,
        prompt: expectedPrompt,
        size: "1024x1536",
        quality: "medium",
        references: [
          {
            role: "style",
            sha256: inkStylePack.settings.style.image.sha256,
          },
          {
            role: "prop",
            sha256: beachDayPack.settings.props["beach-umbrella"].image.sha256,
          },
        ],
      },
      fingerprint: aSha256,
      cost: { kind: "estimate", usCents: 7 },
      offLimits: { status: "not-set" },
      spending: {
        month: "1970-01",
        capUsd: null,
        capUsCents: null,
        spentUsCents: 0,
        heldUsCents: 0,
        totalUsCents: 0,
        byLabel: [],
        day: "1970-01-01",
        dayCount: 0,
        dayLimit: 20,
        stopped: false,
        wouldRefuse:
          "No monthly spending cap is set, so no picture can be drawn. Run spending cap plan --usd <amount> to set a cap first.",
      },
      yesCommand: [
        "meme",
        "make",
        "--concept",
        path,
        "--archetype",
        "beach-ink",
        "--run",
        run,
        "--yes",
        fingerprint,
      ],
    });
    const requestText = JSON.stringify(
      Reflect.get(Object(plan.data), "request"),
    );
    expect(requestText).not.toContain("beach-ink");
    expect(requestText).not.toContain("beach-day");
    expect(requestText).not.toContain("ink-style");
    expect(requestText).not.toContain("beach-umbrella");
    expect(requestText).not.toContain("sandcastle-bucket");
    expect(requestText).not.toContain("low-tide-beach");
    expect(requestText).not.toContain("stubborn little beachgoer");
    expect(requestText).not.toContain("ink-style.png");
  });

  test("beach-paper changes only the style line and image 1", async () => {
    const studio = skeleton();
    const { plan } = await planMeme(studio, ticketConcept, [
      "--archetype",
      "beach-paper",
    ]);
    const expectedPrompt = [
      "A crab holds an umbrella on a wide beach.",
      "Style: cut paper shapes, soft shadows, sky blue background. Image 1 shows this style.",
      "Character: small red crab with one big claw.",
      "Prop: red and white striped beach umbrella. Image 2 shows it.",
    ].join("\n");
    expect(plan.data).toMatchObject({
      finishedPrompt: expectedPrompt,
      references: [
        {
          role: "style",
          sha256: paperStylePack.settings.style.image.sha256,
          path: join(packsDir, "paper-style.png"),
        },
        {
          role: "prop",
          sha256: beachDayPack.settings.props["beach-umbrella"].image.sha256,
          path: join(packsDir, "beach-umbrella.png"),
        },
      ],
    });
  });

  test("no --archetype leaves finished prompt equal to scene, has no references, and names available Archetypes", async () => {
    const studio = skeleton();
    const { plan } = await planMeme(studio, {
      caption: "Low tide, high hopes",
      scene: "A crab holds an umbrella on a wide beach.",
      size: "1024x1536",
      items: { characters: [], props: [], places: [] },
    });
    expect(plan.message).toContain("No style was picked.");
    expect(plan.message).toContain("beach-ink, beach-paper");
    expect(plan.data).toMatchObject({
      finishedPrompt: "A crab holds an umbrella on a wide beach.",
      archetypes: [{ name: "meme-image", version: 1 }],
      packs: [],
      style: null,
      items: [],
      references: [],
    });
  });
});
