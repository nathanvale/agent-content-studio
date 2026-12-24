import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import beachDayPack from "../packs/beach-day@1.json" with { type: "json" };
import { builtInPacks } from "../src/commands/settings.ts";
import { skeleton } from "./support/skeleton.ts";

function writeNamedConcept(
  studio: ReturnType<typeof skeleton>,
  name: string,
  concept: unknown,
): string {
  const path = join(studio.home, name);
  writeFileSync(path, JSON.stringify(concept));
  return path;
}

const sampleConcepts = [
  {
    caption: "Low tide, high hopes.",
    scene: "A crab watches a tiny puddle on a wide beach.",
    size: "1024x1536",
    why: "Tiny puddle versus high hopes.",
    items: { characters: ["crab"] },
    joke: {
      claims: "The tide is low and hopes are high.",
      shows: "A crab staring at a tiny puddle on dry sand.",
      target: ["situation"],
      benign: "Only the tide is disappointing.",
    },
  },
  {
    caption: "Shade sold separately.",
    scene: "A crab sits beside a closed umbrella on bright sand.",
    size: "1536x1024",
    why: "The umbrella is there but closed.",
    items: { characters: ["crab"], props: ["beach-umbrella"] },
    joke: {
      claims: "Shade costs extra at the beach.",
      shows: "A crab sitting next to a closed beach umbrella.",
      target: ["both"],
      benign: "Everyone forgets to open the umbrella.",
    },
  },
] as const;

describe("multi-concept meme make plan refusal prefixes and why-only duplicates", () => {
  test("puts choice prefix only on Concept refusals, never on unknown Archetype or broken Pack", async () => {
    const studio = skeleton();
    const good1 = writeNamedConcept(studio, "good1.json", sampleConcepts[0]);
    const good2 = writeNamedConcept(studio, "good2.json", sampleConcepts[1]);
    const badItem = writeNamedConcept(studio, "bad-item.json", {
      ...sampleConcepts[0],
      items: { characters: ["no-such-crab"] },
    });

    const itemRefused = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      good1,
      "--concept",
      badItem,
      "--concept",
      good2,
      "--archetype",
      "beach-ink",
    ]);
    expect(itemRefused.causeCode).toBe("DOMAIN_ITEM_INVALID");
    expect(itemRefused.message).toMatch(/^Choice 2 \(.*bad-item\.json\):/);

    const unknownArchetype = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      good1,
      "--concept",
      good2,
      "--archetype",
      "no-such-archetype",
    ]);
    expect(unknownArchetype.causeCode).toBe("DOMAIN_ARCHETYPE_INVALID");
    expect(unknownArchetype.message).not.toMatch(/^Choice 1/);

    const brokenPackStudio = skeleton({
      packs: builtInPacks.map((pack) =>
        pack === beachDayPack
          ? {
              ...beachDayPack,
              settings: { ...beachDayPack.settings, "off-limits": [] },
            }
          : pack,
      ),
    });
    const p1 = writeNamedConcept(
      brokenPackStudio,
      "p1.json",
      sampleConcepts[0],
    );
    const p2 = writeNamedConcept(
      brokenPackStudio,
      "p2.json",
      sampleConcepts[1],
    );
    const brokenPackRefused = await brokenPackStudio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      p1,
      "--concept",
      p2,
      "--archetype",
      "beach-ink",
    ]);
    expect(brokenPackRefused.causeCode).toBe("DOMAIN_PACK_UNREADABLE");
    expect(brokenPackRefused.message).not.toMatch(/^Choice 1/);
  });

  test("refuses two Concepts that differ only in why, naming both numbers", async () => {
    const studio = skeleton();
    const first = writeNamedConcept(studio, "a.json", sampleConcepts[0]);
    const second = writeNamedConcept(studio, "b.json", sampleConcepts[1]);
    const differentWhy = writeNamedConcept(studio, "c.json", {
      ...sampleConcepts[0],
      why: "A different explanation for the same meme.",
    });

    const refused = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      first,
      "--concept",
      second,
      "--concept",
      differentWhy,
      "--archetype",
      "beach-ink",
    ]);
    expect(refused.causeCode).toBe("DOMAIN_CONCEPT_UNREADABLE");
    expect(refused.message).toContain("same Concept.");
    expect(refused.message).toContain("1");
    expect(refused.message).toContain("3");
  });
});
