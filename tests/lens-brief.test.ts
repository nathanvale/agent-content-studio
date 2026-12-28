import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import beachDayPack from "../packs/beach-day@1.json" with { type: "json" };
import dryWitPack from "../packs/dry-wit@1.json" with { type: "json" };
import inkStylePack from "../packs/ink-style@1.json" with { type: "json" };
import punPack from "../packs/pun@1.json" with { type: "json" };
import { packSha256Of } from "../src/pack/rules.ts";
import { planMeme, textWith, writeConcept } from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";

const expectedWarmthRule =
  "Laugh with both people, never only at the person who receives it. Never be sarcastic at someone's expense, and never be cruel. Say who the joke is about and why it is still kind.";

const journeyConcept = {
  caption: "The picnic had too much sun. It was toast.",
  scene: "A crab watches a slice of toast on a towel under an umbrella.",
  size: "1024x1536",
  why: "Toast means finished and also a real slice of toast.",
  items: { characters: ["crab"], props: ["beach-umbrella"] },
  joke: {
    claims: "The picnic ended early in the heat.",
    shows: "A real slice of toast relaxing on a beach towel.",
    target: ["situation"],
    benign: "Nothing is harmed except an overheated picnic.",
    wordplay: {
      phrase: "It was toast",
      obvious: "the picnic was finished",
      surprise: "a real slice of toast",
    },
  },
} as const;

function fieldIn(value: unknown, key: string): unknown {
  return Reflect.get(Object(value), key);
}

describe("meme brief command and multi-archetype composition", () => {
  test("meme brief gives the full Joke brief with delivery first, joined avoid, items with meanings, exact Warmth rule, and changes nothing", async () => {
    const studio = skeleton();
    const brief = await studio.run([
      "meme",
      "brief",
      "--archetype",
      "dry-pun",
      "--archetype",
      "beach-ink",
    ]);
    expect(brief).toMatchObject({
      causeCode: "SUCCESS_UNCHANGED",
      transactionState: "unchanged",
      effectClass: "inspect",
    });
    expect(existsSync(studio.stateRoot)).toBe(false);
    expect(brief.data).toMatchObject({
      archetypes: [
        { name: "beach-ink", version: 1 },
        { name: "dry-pun", version: 1 },
      ],
      packs: [
        {
          reference: "beach-day@1",
          version: 1,
          sha256: packSha256Of(beachDayPack),
        },
        {
          reference: "dry-wit@1",
          version: 1,
          sha256: packSha256Of(dryWitPack),
        },
        {
          reference: "ink-style@1",
          version: 1,
          sha256: packSha256Of(inkStylePack),
        },
        {
          reference: "pun@1",
          version: 1,
          sha256: packSha256Of(punPack),
        },
      ],
      lenses: [
        { pack: "dry-wit@1", lens: dryWitPack.settings.lens },
        { pack: "pun@1", lens: punPack.settings.lens },
      ],
      avoid: [
        ...dryWitPack.settings.lens.avoid,
        ...punPack.settings.lens.avoid,
      ],
      wordLimit: 12,
      constraint: "One pun in the whole meme.",
      warmthRule: expectedWarmthRule,
      conceptCount: 3,
    });
    const briefText = JSON.stringify(brief.data);
    expect(briefText).toContain("a stubborn little beachgoer who keeps trying");
    expect(briefText).toContain("fresh reader");
    expect(briefText).toContain("warning");

    const dryOnly = await studio.run([
      "meme",
      "brief",
      "--archetype",
      "dry-wit",
    ]);
    expect(dryOnly.causeCode).toBe("SUCCESS_UNCHANGED");
    expect(dryOnly.data).toMatchObject({
      wordLimit: 12,
      constraint: null,
      warmthRule: expectedWarmthRule,
      conceptCount: 3,
      writeInstructions:
        'Write 3 Concepts, each in its own JSON file. At least one must try something new with "new": true.',
      conceptShape: [
        {
          field: "caption",
          required: true,
          limits: "1 to 2000 characters; at most 12 words",
          meaning: "The text shown with the picture.",
        },
        {
          field: "scene",
          required: true,
          limits:
            "1 to 2000 characters with this set's style and no items; the finished prompt (the scene plus the style and each used item's looks like line) is at most 2,000 characters",
          meaning: "What the picture shows.",
        },
        {
          field: "size",
          required: true,
          limits: "one of 1024x1024, 1024x1536, 1536x1024",
          meaning: "The picture size in pixels.",
        },
        {
          field: "items",
          required: false,
          limits:
            "optional object with characters, props and places lists of Merge keys from this Joke brief; a meme uses at most 4 reference images, counting the style image",
          meaning: "Named Pack items to include in the picture.",
        },
        {
          field: "joke",
          required: true,
          limits: "object with claims, shows, target and benign (no wordplay)",
          meaning:
            "The structured joke parts checked before any picture is made.",
        },
        {
          field: "joke.claims",
          required: true,
          limits: "1 to 300 characters on one line",
          meaning: "What the words claim.",
        },
        {
          field: "joke.shows",
          required: true,
          limits: "1 to 300 characters on one line",
          meaning: "What the picture shows instead.",
        },
        {
          field: "joke.target",
          required: true,
          limits:
            "non-empty list without repeats from situation, both, sender, recipient; never recipient alone",
          meaning: "Who or what the joke is about.",
        },
        {
          field: "joke.benign",
          required: true,
          limits: "1 to 300 characters on one line",
          meaning: "What is slightly wrong, and why it is still kind.",
        },
        {
          field: "joke.wordplay",
          required: false,
          limits: "refused when no trick Lens is picked",
          meaning: "The pun phrase and its obvious and surprise meanings.",
        },
        {
          field: "why",
          required: false,
          limits: "1 to 2000 characters; kept and never sent",
          meaning: "Optional extra note for the person reviewing the Concept.",
        },
        {
          field: "new",
          required: false,
          limits:
            "true only (omit when not new); kept and never sent; required on at least one Concept when planning 2 or 3",
          meaning: "Marks a Concept that tries something new.",
        },
      ],
    });

    expect(brief.data).toMatchObject({
      conceptCount: 3,
      writeInstructions:
        'Write 3 Concepts, each in its own JSON file. At least one must try something new with "new": true.',
      conceptShape: [
        {
          field: "caption",
          required: true,
          limits: "1 to 2000 characters; at most 12 words",
          meaning: "The text shown with the picture.",
        },
        {
          field: "scene",
          required: true,
          limits:
            "1 to 1908 characters with this set's style and no items; the finished prompt (the scene plus the style and each used item's looks like line) is at most 2,000 characters",
          meaning: "What the picture shows.",
        },
        {
          field: "size",
          required: true,
          limits: "one of 1024x1024, 1024x1536, 1536x1024",
          meaning: "The picture size in pixels.",
        },
        {
          field: "items",
          required: false,
          limits:
            "optional object with characters, props and places lists of Merge keys from this Joke brief; a meme uses at most 4 reference images, counting the style image",
          meaning: "Named Pack items to include in the picture.",
        },
        {
          field: "joke",
          required: true,
          limits: "object with claims, shows, target, benign and wordplay",
          meaning:
            "The structured joke parts checked before any picture is made.",
        },
        {
          field: "joke.claims",
          required: true,
          limits: "1 to 300 characters on one line",
          meaning: "What the words claim.",
        },
        {
          field: "joke.shows",
          required: true,
          limits: "1 to 300 characters on one line",
          meaning: "What the picture shows instead.",
        },
        {
          field: "joke.target",
          required: true,
          limits:
            "non-empty list without repeats from situation, both, sender, recipient; never recipient alone",
          meaning: "Who or what the joke is about.",
        },
        {
          field: "joke.benign",
          required: true,
          limits: "1 to 300 characters on one line",
          meaning: "What is slightly wrong, and why it is still kind.",
        },
        {
          field: "joke.wordplay",
          required: true,
          limits:
            "object with phrase (exact whole words in order in the caption), obvious and surprise, each 1 to 300 characters on one line",
          meaning: "The pun phrase and its obvious and surprise meanings.",
        },
        {
          field: "why",
          required: false,
          limits: "1 to 2000 characters; kept and never sent",
          meaning: "Optional extra note for the person reviewing the Concept.",
        },
        {
          field: "new",
          required: false,
          limits:
            "true only (omit when not new); kept and never sent; required on at least one Concept when planning 2 or 3",
          meaning: "Marks a Concept that tries something new.",
        },
      ],
    });
  });

  test("meme brief deduplicates shared avoid lines and returns null constraint for a trick Lens without one", async () => {
    const sharedLine = "explaining the joke";
    const studio = skeleton({
      packs: [
        {
          ...dryWitPack,
          name: "shared-delivery",
          settings: {
            lens: {
              ...dryWitPack.settings.lens,
              avoid: [sharedLine, "shouting"],
            },
          },
        },
        {
          ...punPack,
          name: "no-constraint-trick",
          settings: {
            lens: {
              slot: "trick",
              source: punPack.settings.lens.source,
              incongruity: punPack.settings.lens.incongruity,
              rules: punPack.settings.lens.rules,
              avoid: [sharedLine, "forced spelling"],
              good: punPack.settings.lens.good,
              flat: punPack.settings.lens.flat,
            },
          },
        },
      ],
      archetypes: [
        {
          name: "shared-mix",
          version: 1,
          about: "Shared avoid line and trick with no constraint.",
          packs: ["shared-delivery@1", "no-constraint-trick@1"],
        },
      ],
    });
    const brief = await studio.run([
      "meme",
      "brief",
      "--archetype",
      "shared-mix",
    ]);
    expect(brief.causeCode).toBe("SUCCESS_UNCHANGED");
    expect(brief.data).toMatchObject({
      avoid: [sharedLine, "shouting", "forced spelling"],
      constraint: null,
    });
  });

  test("the brief's scene limit with beach-ink style (1908 chars) matches meme make plan on both sides", async () => {
    const studio = skeleton();
    const ok = await planMeme(
      studio,
      {
        ...journeyConcept,
        items: { characters: [], props: [], places: [] },
        scene: "s".repeat(1908),
      },
      ["--archetype", "dry-pun", "--archetype", "beach-ink"],
    );
    expect(ok.plan.causeCode).toBe("SUCCESS_UNCHANGED");

    const overConcept = writeConcept(studio, {
      ...journeyConcept,
      items: { characters: [], props: [], places: [] },
      scene: "s".repeat(1909),
    });
    const over = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      overConcept,
      "--archetype",
      "dry-pun",
      "--archetype",
      "beach-ink",
    ]);
    expect(over.causeCode).toBe("DOMAIN_ITEM_INVALID");
    expect(over.message).toContain("2001");
  });

  test("meme brief refuses missing --archetype, unknown --warmth flag, and Archetype sets with no delivery", async () => {
    const studio = skeleton();
    expect(await studio.run(["meme", "brief"])).toMatchObject({
      causeCode: "USAGE_INVALID_INVOCATION",
    });
    expect(
      await studio.run([
        "meme",
        "brief",
        "--archetype",
        "dry-wit",
        "--warmth",
        "off",
      ]),
    ).toMatchObject({
      causeCode: "USAGE_INVALID_INVOCATION",
    });
    expect(
      await studio.run(["meme", "brief", "--archetype", "beach-ink"]),
    ).toMatchObject({
      causeCode: "DOMAIN_ARCHETYPE_INVALID",
      message: textWith("dry-pun, dry-wit"),
    });
  });

  test("meme brief repairs for unknown, Plain and no-delivery Archetypes name Archetypes to pass and never suggest leaving --archetype out", async () => {
    const studio = skeleton();
    const unknown = await studio.run([
      "meme",
      "brief",
      "--archetype",
      "unknown-one",
    ]);
    expect(unknown.causeCode).toBe("DOMAIN_ARCHETYPE_INVALID");
    expect(unknown.message).toContain(
      "beach-ink, beach-paper, dry-pun, dry-wit",
    );
    expect(unknown.message.toLowerCase()).not.toContain(
      "leave --archetype out",
    );
    expect(unknown.repairAction).not.toBeNull();
    expect((unknown.repairAction ?? "").toLowerCase()).not.toContain(
      "leave --archetype out",
    );

    for (const plain of ["meme-image", "audio-overview"]) {
      const refused = await studio.run(["meme", "brief", "--archetype", plain]);
      expect(refused.causeCode, plain).toBe("DOMAIN_ARCHETYPE_INVALID");
      expect(refused.message, plain).toContain(
        "beach-ink, beach-paper, dry-pun, dry-wit",
      );
      expect(refused.message.toLowerCase(), plain).not.toContain(
        "leave --archetype out",
      );
      expect(refused.repairAction, plain).not.toBeNull();
      expect((refused.repairAction ?? "").toLowerCase(), plain).not.toContain(
        "leave --archetype out",
      );
    }

    const noDelivery = await studio.run([
      "meme",
      "brief",
      "--archetype",
      "beach-ink",
    ]);
    expect(noDelivery.causeCode).toBe("DOMAIN_ARCHETYPE_INVALID");
    expect(noDelivery.message).toContain("dry-pun, dry-wit");
    expect(noDelivery.message.toLowerCase()).not.toContain(
      "leave --archetype out",
    );
    expect(noDelivery.repairAction).not.toBeNull();
    expect((noDelivery.repairAction ?? "").toLowerCase()).not.toContain(
      "leave --archetype out",
    );
  });

  test("naming both Archetypes twice and in either order gives the same Plan apart from the Run key", async () => {
    const studio = skeleton();
    const first = await planMeme(studio, journeyConcept, [
      "--archetype",
      "dry-pun",
      "--archetype",
      "beach-ink",
    ]);
    const second = await planMeme(studio, journeyConcept, [
      "--archetype",
      "beach-ink",
      "--archetype",
      "dry-pun",
      "--archetype",
      "beach-ink",
      "--archetype",
      "dry-pun",
    ]);
    const normalize = (plan: typeof first) => {
      const data: unknown = plan.plan.data;
      return {
        caption: fieldIn(data, "caption"),
        scene: fieldIn(data, "scene"),
        finishedPrompt: fieldIn(data, "finishedPrompt"),
        size: fieldIn(data, "size"),
        quality: fieldIn(data, "quality"),
        archetypes: fieldIn(data, "archetypes"),
        packs: fieldIn(data, "packs"),
        style: fieldIn(data, "style"),
        items: fieldIn(data, "items"),
        references: fieldIn(data, "references"),
        joke: fieldIn(data, "joke"),
        why: fieldIn(data, "why"),
        cost: fieldIn(data, "cost"),
        yesFlags: plan.yes.filter(
          (arg) => arg !== plan.run && arg !== plan.fingerprint,
        ),
      };
    };
    expect(normalize(second)).toEqual(normalize(first));
  });
});
