import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import dryWitPack from "../packs/dry-wit@1.json" with { type: "json" };
import punPack from "../packs/pun@1.json" with { type: "json" };
import { madeUpConcept, textWith, writeConcept } from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";

function packHeader(name: string, version = 1) {
  return {
    $schema: "urn:agent-content-studio:pack-format:1",
    packFormat: 1,
    name,
    version,
  };
}

function validDeliveryLens(overrides: Record<string, unknown> = {}) {
  return {
    slot: "delivery",
    source: {
      book: "Sample Book",
      author: "Sample Author",
      line: "A short grounding line.",
    },
    incongruity: "Calm words against a silly picture.",
    rules: ["Keep it calm."],
    avoid: ["shouting"],
    wordLimit: 12,
    good: [
      { caption: "One calm line.", scene: "Scene one.", why: "Reason one." },
      { caption: "Two calm lines.", scene: "Scene two.", why: "Reason two." },
      {
        caption: "Three calm lines.",
        scene: "Scene three.",
        why: "Reason three.",
      },
    ],
    flat: {
      caption: "So loud!",
      scene: "Loud scene.",
      why: "Too loud.",
    },
    ...overrides,
  };
}

function validTrickLens(overrides: Record<string, unknown> = {}) {
  return {
    slot: "trick",
    source: {
      book: "Trick Book",
      author: "Trick Author",
      line: "Everyday words taken literally.",
    },
    incongruity: "One phrase with two meanings.",
    rules: ["Use one phrase."],
    avoid: ["forced spelling"],
    constraint: "One pun only.",
    good: [
      { caption: "It was toast.", scene: "Toast on towel.", why: "Two ways." },
      { caption: "On a roll.", scene: "On a bread roll.", why: "Two ways." },
      { caption: "Out of shell.", scene: "Empty shell.", why: "Two ways." },
    ],
    flat: {
      caption: "Forced pun.",
      scene: "Plain scene.",
      why: "No second meaning.",
    },
    ...overrides,
  };
}

const validDryJoke = {
  claims: "Everything is going smoothly.",
  shows: "The umbrella is flying away.",
  target: ["situation"],
  benign: "Only a beach umbrella is lost.",
};

describe("Lens Pack parsing and bounds", () => {
  test("accepts delivery with wordLimit 12 and 300-char lines, and refuses wordLimit 13, 0, non-integer, and delivery with constraint", async () => {
    const line300 = "a".repeat(300);
    const rules12 = Array.from({ length: 12 }, (_, i) => `Rule ${String(i)}`);
    const studioOk = skeleton({
      packs: [
        {
          ...packHeader("ok-delivery"),
          settings: {
            lens: validDeliveryLens({
              wordLimit: 12,
              incongruity: line300,
              rules: rules12,
              avoid: rules12,
            }),
          },
        },
      ],
      archetypes: [
        {
          name: "ok-arch",
          version: 1,
          about: "Valid delivery lens.",
          packs: ["ok-delivery@1"],
        },
      ],
    });
    const conceptPath = writeConcept(studioOk, {
      ...madeUpConcept,
      joke: validDryJoke,
    });
    expect(
      await studioOk.run([
        "meme",
        "make",
        "plan",
        "--concept",
        conceptPath,
        "--archetype",
        "ok-arch",
      ]),
    ).toMatchObject({ causeCode: "SUCCESS_UNCHANGED" });

    const invalidCases: readonly [string, Record<string, unknown>][] = [
      ["wordLimit 13", validDeliveryLens({ wordLimit: 13 })],
      ["wordLimit 0", validDeliveryLens({ wordLimit: 0 })],
      ["wordLimit 4.5", validDeliveryLens({ wordLimit: 4.5 })],
      [
        "delivery with constraint",
        validDeliveryLens({ constraint: "Not allowed here." }),
      ],
      ["trick with wordLimit", validTrickLens({ wordLimit: 10 })],
      [
        "4 good examples",
        validDeliveryLens({
          good: [
            ...validDeliveryLens().good,
            { caption: "Four.", scene: "Scene four.", why: "Reason four." },
          ],
        }),
      ],
      [
        "2 good examples",
        validDeliveryLens({ good: validDeliveryLens().good.slice(0, 2) }),
      ],
      [
        "13 rules",
        validDeliveryLens({
          rules: Array.from({ length: 13 }, (_, i) => `Rule ${String(i)}`),
        }),
      ],
      ["0 rules", validDeliveryLens({ rules: [] })],
      [
        "13 avoid lines",
        validDeliveryLens({
          avoid: Array.from({ length: 13 }, (_, i) => `Avoid ${String(i)}`),
        }),
      ],
      ["0 avoid lines", validDeliveryLens({ avoid: [] })],
      [
        "301-char incongruity",
        validDeliveryLens({ incongruity: "a".repeat(301) }),
      ],
      ["multiline rule", validDeliveryLens({ rules: ["Line one\nLine two"] })],
      ["unknown field on lens", validDeliveryLens({ extra: "nope" })],
      [
        "unknown field on source",
        validDeliveryLens({
          source: {
            book: "B",
            author: "A",
            line: "L",
            year: 2020,
          },
        }),
      ],
      [
        "unknown field on flat example",
        validDeliveryLens({
          flat: { caption: "C", scene: "S", why: "W", extra: "X" },
        }),
      ],
      ["unknown slot", validDeliveryLens({ slot: "other" })],
    ];

    for (const [label, lens] of invalidCases) {
      const studio = skeleton({
        packs: [{ ...packHeader("bad-lens"), settings: { lens } }],
        archetypes: [
          {
            name: "bad-arch",
            version: 1,
            about: "Invalid lens.",
            packs: ["bad-lens@1"],
          },
        ],
      });
      const path = writeConcept(studio, {
        ...madeUpConcept,
        joke: validDryJoke,
      });
      const refused = await studio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        path,
        "--archetype",
        "bad-arch",
      ]);
      expect(refused.causeCode, label).toBe("DOMAIN_PACK_UNREADABLE");
      expect(existsSync(studio.stateRoot), label).toBe(false);
    }
  });

  test("lens refusals cut long echoed values with shortValueOf", async () => {
    const longText = "z".repeat(60);
    const cutText = `${JSON.stringify(longText).slice(0, 40)}...`;
    const cutCases: readonly [string, Record<string, unknown>][] = [
      ["unknown delivery field", validDeliveryLens({ [longText]: "nope" })],
      ["unknown trick field", validTrickLens({ [longText]: "nope" })],
      [
        "unknown source field",
        validDeliveryLens({
          source: {
            book: "B",
            author: "A",
            line: "L",
            [longText]: "nope",
          },
        }),
      ],
      [
        "unknown example field",
        validDeliveryLens({
          flat: { caption: "C", scene: "S", why: "W", [longText]: "nope" },
        }),
      ],
      ["unknown slot value", validDeliveryLens({ slot: longText })],
    ];
    for (const [label, lens] of cutCases) {
      const studio = skeleton({
        packs: [{ ...packHeader("cut-lens"), settings: { lens } }],
        archetypes: [
          {
            name: "cut-arch",
            version: 1,
            about: "Long echoed field.",
            packs: ["cut-lens@1"],
          },
        ],
      });
      const path = writeConcept(studio, {
        ...madeUpConcept,
        joke: validDryJoke,
      });
      const refused = await studio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        path,
        "--archetype",
        "cut-arch",
      ]);
      expect(refused.causeCode, label).toBe("DOMAIN_PACK_UNREADABLE");
      expect(refused.message, label).toContain(cutText);
      expect(refused.message, label).not.toContain(longText);
    }
  });

  test("refuses a Pack that sets warmth or any unknown Setting", async () => {
    const studio = skeleton({
      packs: [
        {
          ...packHeader("warmth-override"),
          settings: {
            lens: validDeliveryLens(),
            warmth: "off",
          },
        },
      ],
      archetypes: [
        {
          name: "warmth-arch",
          version: 1,
          about: "Tries to override warmth.",
          packs: ["warmth-override@1"],
        },
      ],
    });
    const path = writeConcept(studio, {
      ...madeUpConcept,
      joke: validDryJoke,
    });
    const refused = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      path,
      "--archetype",
      "warmth-arch",
    ]);
    expect(refused).toMatchObject({
      causeCode: "DOMAIN_PACK_UNREADABLE",
      message: textWith("warmth"),
    });
  });

  test("refuses two Packs holding a Lens for the same slot even when identical, naming slot and both Packs, order-independent", async () => {
    const identical = validDeliveryLens();
    const studio = skeleton({
      packs: [
        { ...packHeader("alpha-lens"), settings: { lens: identical } },
        { ...packHeader("beta-lens"), settings: { lens: identical } },
      ],
      archetypes: [
        {
          name: "arch-a",
          version: 1,
          about: "Alpha delivery.",
          packs: ["alpha-lens@1"],
        },
        {
          name: "arch-b",
          version: 1,
          about: "Beta delivery.",
          packs: ["beta-lens@1"],
        },
      ],
    });
    const path = writeConcept(studio, {
      ...madeUpConcept,
      joke: validDryJoke,
    });
    const ab = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      path,
      "--archetype",
      "arch-a",
      "--archetype",
      "arch-b",
    ]);
    const ba = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      path,
      "--archetype",
      "arch-b",
      "--archetype",
      "arch-a",
    ]);
    expect(ab.causeCode).toBe("DOMAIN_PACK_UNREADABLE");
    expect(ab.message).toContain("delivery");
    expect(ab.message).toContain("alpha-lens@1");
    expect(ab.message).toContain("beta-lens@1");
    expect(ba.message).toBe(ab.message);
  });

  test("refuses two Packs holding a trick Lens in the same slot, naming slot and both Packs, order-independent", async () => {
    const identicalTrick = validTrickLens();
    const studio = skeleton({
      packs: [
        {
          ...packHeader("base-delivery"),
          settings: { lens: validDeliveryLens() },
        },
        { ...packHeader("alpha-trick"), settings: { lens: identicalTrick } },
        { ...packHeader("beta-trick"), settings: { lens: identicalTrick } },
      ],
      archetypes: [
        {
          name: "trick-a",
          version: 1,
          about: "Alpha trick.",
          packs: ["base-delivery@1", "alpha-trick@1"],
        },
        {
          name: "trick-b",
          version: 1,
          about: "Beta trick.",
          packs: ["beta-trick@1"],
        },
      ],
    });
    const path = writeConcept(studio, {
      ...madeUpConcept,
      joke: validDryJoke,
    });
    const ab = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      path,
      "--archetype",
      "trick-a",
      "--archetype",
      "trick-b",
    ]);
    const ba = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      path,
      "--archetype",
      "trick-b",
      "--archetype",
      "trick-a",
    ]);
    expect(ab.causeCode).toBe("DOMAIN_PACK_UNREADABLE");
    expect(ab.message).toContain("trick");
    expect(ab.message).toContain("alpha-trick@1");
    expect(ab.message).toContain("beta-trick@1");
    expect(ba.message).toBe(ab.message);
  });

  test("built-in Lens Packs: every good example keeps its delivery Pack word limit", () => {
    const limit = dryWitPack.settings.lens.wordLimit;
    const countWords = (caption: string) =>
      caption
        .trim()
        .split(/\s+/)
        .filter((token) => /[\p{L}\p{N}]/u.test(token)).length;
    for (const example of dryWitPack.settings.lens.good) {
      expect(countWords(example.caption), example.caption).toBeLessThanOrEqual(
        limit,
      );
    }
    for (const example of punPack.settings.lens.good) {
      expect(countWords(example.caption), example.caption).toBeLessThanOrEqual(
        limit,
      );
    }
  });

  test("archetype list includes dry-wit and dry-pun with style null and their Lenses", async () => {
    const studio = skeleton();
    const listed = await studio.run(["archetype", "list"]);
    expect(listed.causeCode).toBe("SUCCESS_UNCHANGED");
    expect(listed.data).toMatchObject({
      broken: [],
      archetypes: [
        { name: "beach-ink", lenses: [] },
        { name: "beach-paper", lenses: [] },
        {
          name: "dry-pun",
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
        },
        {
          name: "dry-wit",
          style: null,
          lenses: [
            {
              slot: "delivery",
              pack: "dry-wit@1",
              book: "Baking with Kafka",
              author: "Tom Gauld",
            },
          ],
        },
      ],
    });
  });
});
