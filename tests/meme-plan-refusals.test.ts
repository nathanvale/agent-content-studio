import { describe, expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import beachDayPack from "../packs/beach-day@1.json" with { type: "json" };
import { conceptRealPath } from "../src/commands/meme-flags.ts";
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
    new: true,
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

  test("refuses two Concepts that differ only in item order or a repeated item, and accepts really different items", async () => {
    const studio = skeleton();
    const ordered = writeNamedConcept(studio, "ordered.json", {
      ...sampleConcepts[0],
      items: {
        characters: ["crab"],
        props: ["beach-umbrella", "sandcastle-bucket"],
      },
    });
    const reversed = writeNamedConcept(studio, "reversed.json", {
      ...sampleConcepts[0],
      items: {
        characters: ["crab"],
        props: ["sandcastle-bucket", "beach-umbrella"],
      },
    });
    const orderRefused = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      ordered,
      "--concept",
      reversed,
      "--archetype",
      "beach-ink",
    ]);
    expect(orderRefused.causeCode).toBe("DOMAIN_CONCEPT_UNREADABLE");
    expect(orderRefused.message).toContain("same Concept.");
    expect(orderRefused.message).toContain("1");
    expect(orderRefused.message).toContain("2");

    const singleItem = writeNamedConcept(studio, "single-item.json", {
      ...sampleConcepts[0],
      items: {
        characters: ["crab"],
        props: ["beach-umbrella"],
      },
    });
    const repeatedItem = writeNamedConcept(studio, "repeated-item.json", {
      ...sampleConcepts[0],
      items: {
        characters: ["crab"],
        props: ["beach-umbrella", "beach-umbrella"],
      },
    });
    const repeatRefused = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      singleItem,
      "--concept",
      repeatedItem,
      "--archetype",
      "beach-ink",
    ]);
    expect(repeatRefused.causeCode).toBe("DOMAIN_CONCEPT_UNREADABLE");
    expect(repeatRefused.message).toContain("same Concept.");
    expect(repeatRefused.message).toContain("1");
    expect(repeatRefused.message).toContain("2");

    const otherItem = writeNamedConcept(studio, "other-item.json", {
      ...sampleConcepts[0],
      items: {
        characters: ["crab"],
        props: ["sandcastle-bucket"],
      },
      new: true,
    });
    const accepted = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      singleItem,
      "--concept",
      otherItem,
      "--archetype",
      "beach-ink",
    ]);
    expect(accepted.causeCode).toBe("SUCCESS_UNCHANGED");
  });

  test("conceptRealPath refuses a missing Concept file without throwing and still detects symlink duplicates", async () => {
    const studio = skeleton();
    const missing = conceptRealPath("gone.json", studio.home, 2);
    expect(missing.ok).toBe(false);
    if (missing.ok) throw new Error("Expected refusal.");
    expect(missing.causeCode).toBe("DOMAIN_CONCEPT_UNREADABLE");
    expect(missing.message).toContain("Choice 2 (gone.json):");
    expect(missing.message).toContain("Pass --concept");

    const subDir = join(studio.home, "sub");
    mkdirSync(subDir, { recursive: true });
    const original = join(subDir, "orig.json");
    writeFileSync(original, JSON.stringify(sampleConcepts[0]));
    const linkedDir = join(studio.home, "linked-sub");
    symlinkSync(subDir, linkedDir);
    const linked = join(linkedDir, "orig.json");
    const firstReal = conceptRealPath(original, studio.home, 1);
    const secondReal = conceptRealPath(linked, studio.home, 2);
    expect(firstReal.ok).toBe(true);
    expect(secondReal.ok).toBe(true);
    if (!firstReal.ok || !secondReal.ok) throw new Error("Expected real path.");
    expect(firstReal.path).toBe(secondReal.path);

    const sameViaLink = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      original,
      "--concept",
      linked,
      "--archetype",
      "beach-ink",
    ]);
    expect(sameViaLink.causeCode).toBe("DOMAIN_CONCEPT_UNREADABLE");
    expect(sameViaLink.message).toContain("same Concept file");
    expect(sameViaLink.message).toContain("1");
    expect(sameViaLink.message).toContain("2");
  });
});
