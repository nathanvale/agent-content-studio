import { describe, expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HandedInImageStudio } from "../src/handed-in/image-studio.ts";
import { readBytes } from "../src/shared/read-bytes.ts";
import { aSha256, madeUpConcept, textIn, textWith } from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";

function fieldIn(value: unknown, key: string): unknown {
  return Reflect.get(Object(value), key);
}

function keysOf(value: unknown): readonly string[] {
  return typeof value === "object" && value !== null ? Object.keys(value) : [];
}

function entriesOf(value: unknown): readonly (readonly [string, unknown])[] {
  return typeof value === "object" && value !== null
    ? Object.entries(value)
    : [];
}

function listIn(value: unknown, key: string): readonly unknown[] {
  const found = fieldIn(value, key);
  if (!Array.isArray(found)) throw new Error(`Expected array at ${key}.`);
  return found;
}

function stringListIn(value: unknown, key: string): readonly string[] {
  return listIn(value, key).map(String);
}

function writeNamedConcept(
  studio: ReturnType<typeof skeleton>,
  name: string,
  concept: unknown,
): string {
  const path = join(studio.home, name);
  writeFileSync(path, JSON.stringify(concept));
  return path;
}

const threeConcepts = [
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
    caption: "The picnic had too much sun. It was toast.",
    scene: "A crab watches a slice of toast on a towel under an umbrella.",
    size: "1024x1024",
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

describe("meme make plan with 1, 2, 3 and 4 Concepts", () => {
  test("one-file draw and hand-in Plans match 1a10fde data without offLimits and pin key order", async () => {
    const drawStudio = skeleton();
    const drawConcept = writeNamedConcept(
      drawStudio,
      "one.json",
      madeUpConcept,
    );
    const drawPlan = await drawStudio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      drawConcept,
    ]);
    expect(drawPlan.causeCode).toBe("SUCCESS_UNCHANGED");
    expect(fieldIn(drawPlan.data, "choices")).toBeUndefined();
    expect(fieldIn(drawPlan.data, "offLimits")).toEqual({ status: "not-set" });
    const drawKeys = keysOf(drawPlan.data);
    expect(drawKeys).toEqual([
      "run",
      "caption",
      "scene",
      "finishedPrompt",
      "size",
      "quality",
      "archetypes",
      "packs",
      "style",
      "items",
      "references",
      "joke",
      "why",
      "fingerprint",
      "yesCommand",
      "request",
      "cost",
      "offLimits",
    ]);
    const drawWithoutOffLimits = Object.fromEntries(
      entriesOf(drawPlan.data).filter(([key]) => key !== "offLimits"),
    );
    const drawRun = textIn(drawPlan.data, "run");
    const drawFp = textIn(drawPlan.data, "fingerprint");
    expect(drawWithoutOffLimits).toEqual({
      run: drawRun,
      caption: madeUpConcept.caption,
      scene: madeUpConcept.scene,
      finishedPrompt: madeUpConcept.scene,
      size: madeUpConcept.size,
      quality: "medium",
      archetypes: [{ name: "meme-image", version: 1 }],
      packs: [],
      style: null,
      items: [],
      references: [],
      joke: null,
      why: null,
      fingerprint: aSha256,
      yesCommand: [
        "meme",
        "make",
        "--concept",
        drawConcept,
        "--run",
        drawRun,
        "--yes",
        drawFp,
      ],
      request: {
        run: drawRun,
        caption: madeUpConcept.caption,
        prompt: madeUpConcept.scene,
        size: madeUpConcept.size,
        quality: "medium",
        references: [],
      },
      cost: { kind: "estimate", usCents: 7 },
    });

    const handInStudio = skeleton({
      imageStudioPort: (stateRoot) =>
        new HandedInImageStudio(join(stateRoot, "hand-in"), readBytes),
    });
    const handInConcept = writeNamedConcept(
      handInStudio,
      "one.json",
      madeUpConcept,
    );
    const handInPlan = await handInStudio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      handInConcept,
      "--made-with",
      "a drawing app",
      "--source-type",
      "digitalCreation",
    ]);
    expect(handInPlan.causeCode).toBe("SUCCESS_UNCHANGED");
    expect(fieldIn(handInPlan.data, "choices")).toBeUndefined();
    expect(fieldIn(handInPlan.data, "offLimits")).toEqual({
      status: "not-set",
    });
    expect(keysOf(handInPlan.data)).toEqual([
      "run",
      "caption",
      "scene",
      "finishedPrompt",
      "size",
      "quality",
      "archetypes",
      "packs",
      "style",
      "items",
      "references",
      "joke",
      "why",
      "fingerprint",
      "yesCommand",
      "path",
      "madeWith",
      "digitalSourceType",
      "cost",
      "offLimits",
    ]);
  });

  test("two and three Concepts give data.choices in order with distinct runs, fingerprints, costs, and explanation-last key order", async () => {
    const studio = skeleton();
    const first = writeNamedConcept(studio, "c1.json", threeConcepts[0]);
    const second = writeNamedConcept(studio, "c2.json", threeConcepts[1]);
    const third = writeNamedConcept(studio, "c3.json", threeConcepts[2]);

    const twoPlan = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      first,
      "--concept",
      third,
      "--archetype",
      "dry-wit",
      "--archetype",
      "beach-ink",
    ]);
    expect(twoPlan.causeCode).toBe("SUCCESS_UNCHANGED");
    expect(listIn(twoPlan.data, "choices")).toHaveLength(2);
    expect(studio.fakes.imageStudio.calls).toEqual([]);

    const threePlan = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      first,
      "--concept",
      second,
      "--concept",
      third,
      "--archetype",
      "beach-ink",
    ]);
    expect(threePlan.causeCode).toBe("SUCCESS_UNCHANGED");
    expect(studio.fakes.imageStudio.calls).toEqual([]);
    expect(existsSync(studio.stateRoot)).toBe(false);
    const choices = listIn(threePlan.data, "choices");
    expect(choices).toHaveLength(3);
    expect(choices.map((entry) => fieldIn(entry, "number"))).toEqual([1, 2, 3]);
    expect(choices.map((entry) => fieldIn(entry, "concept"))).toEqual([
      first,
      second,
      third,
    ]);
    const runs = choices.map((entry) => textIn(entry, "run"));
    expect(new Set(runs).size).toBe(3);
    const fingerprints = choices.map((entry) => textIn(entry, "fingerprint"));
    expect(new Set(fingerprints).size).toBe(3);
    for (const choice of choices) {
      const keys = keysOf(choice);
      expect(keys.indexOf("caption")).toBeLessThan(keys.indexOf("scene"));
      expect(keys.indexOf("scene")).toBeLessThan(keys.indexOf("joke"));
      expect(keys.indexOf("joke")).toBeLessThan(keys.indexOf("why"));
      expect(fieldIn(choice, "offLimits")).toEqual({ status: "not-set" });
    }
    expect(threePlan.message).toBe(
      `Plan: 3 choices (fake-image-studio): 1. "${threeConcepts[0].caption}" (estimated cost: 7 US cents); 2. "${threeConcepts[1].caption}" (estimated cost: 5 US cents); 3. "${threeConcepts[2].caption}" [new] (estimated cost: 6 US cents). No Lens was picked, so the joke was not checked. No off-limits list is set, so nothing was checked against one. Pick one by running that choice's yesCommand; nothing is made or sent before that, and only the picked one is asked for.`,
    );

    const pickTwo = stringListIn(choices[1], "yesCommand");
    const made = await studio.run(pickTwo);
    expect(made.causeCode).toBe("SUCCESS_COMPLETED");
    expect(studio.fakes.imageStudio.sent).toHaveLength(1);
    expect(studio.fakes.imageStudio.sent[0]?.run.text).toBe(runs[1]);
    expect(studio.fakes.imageStudio.sent[0]?.caption).toBe(
      threeConcepts[1].caption,
    );
  });

  test("handed-in multi-concept Plan states no cost and gives each choice its own path", async () => {
    const studio = skeleton({
      imageStudioPort: (stateRoot) =>
        new HandedInImageStudio(join(stateRoot, "hand-in"), readBytes),
    });
    const first = writeNamedConcept(studio, "c1.json", threeConcepts[0]);
    const second = writeNamedConcept(studio, "c2.json", threeConcepts[2]);
    const planned = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      first,
      "--concept",
      second,
      "--archetype",
      "beach-ink",
      "--made-with",
      "a drawing app",
      "--source-type",
      "digitalCreation",
    ]);
    expect(planned.causeCode).toBe("SUCCESS_UNCHANGED");
    const choices = listIn(planned.data, "choices");
    expect(choices).toHaveLength(2);
    expect(textIn(choices[0], "path")).not.toBe(textIn(choices[1], "path"));
    expect(fieldIn(choices[0], "cost")).toBeNull();
    expect(fieldIn(choices[1], "cost")).toBeNull();
    expect(planned.message).toContain("no cost");
    expect(planned.message).toContain("yesCommand");
    expect(planned.message).toContain("nothing is made or sent");
  });

  test("four Concepts on meme make plan is refused naming the limit 3, and meme make refuses two Concepts", async () => {
    const studio = skeleton();
    const files = [0, 1, 2, 3].map((index) =>
      writeNamedConcept(studio, `c${String(index)}.json`, {
        ...madeUpConcept,
        caption: `Caption ${String(index)}`,
      }),
    );
    const refused = await studio.run([
      "meme",
      "make",
      "plan",
      ...files.flatMap((file) => ["--concept", file]),
    ]);
    expect(refused).toMatchObject({
      causeCode: "DOMAIN_CONCEPT_UNREADABLE",
      message: textWith("3"),
    });

    const repeatMake = await studio.run([
      "meme",
      "make",
      "--concept",
      files[0] ?? "",
      "--concept",
      files[1] ?? "",
      "--run",
      "run-test-1",
      "--yes",
      "0".repeat(64),
    ]);
    expect(repeatMake.causeCode).toBe("USAGE_INVALID_INVOCATION");
  });

  test("one bad Concept in position 1, 2, or 3 refuses the whole Plan with its cause code and number plus file name", async () => {
    const studio = skeleton();
    const good1 = writeNamedConcept(studio, "good1.json", threeConcepts[0]);
    const good2 = writeNamedConcept(studio, "good2.json", threeConcepts[2]);
    const badJson = join(studio.home, "broken.json");
    writeFileSync(badJson, "{not json");
    const badJoke = writeNamedConcept(studio, "bad-joke.json", {
      ...threeConcepts[0],
      caption:
        "one two three four five six seven eight nine ten eleven twelve thirteen",
    });

    const planArgs = (
      paths: readonly [string, string, string],
      extra: readonly string[] = [],
    ) => [
      "meme",
      "make",
      "plan",
      ...paths.flatMap((p) => ["--concept", p]),
      ...extra,
    ];
    for (const [position, paths] of [
      [1, [badJson, good1, good2]],
      [2, [good1, badJson, good2]],
      [3, [good1, good2, badJson]],
    ] as const) {
      const refused = await studio.run(planArgs(paths));
      expect(refused.causeCode, `pos ${String(position)}`).toBe(
        "DOMAIN_CONCEPT_UNREADABLE",
      );
      expect(refused.message, `pos ${String(position)}`).toMatch(
        new RegExp(`^Choice ${String(position)} \\(.*broken\\.json\\):`),
      );
    }

    for (const [position, paths] of [
      [1, [badJoke, good1, good2]],
      [2, [good1, badJoke, good2]],
      [3, [good1, good2, badJoke]],
    ] as const) {
      const refused = await studio.run(
        planArgs(paths, ["--archetype", "dry-wit", "--archetype", "beach-ink"]),
      );
      expect(refused.causeCode, `joke pos ${String(position)}`).toBe(
        "DOMAIN_JOKE_INVALID",
      );
      expect(refused.message, `joke pos ${String(position)}`).toMatch(
        new RegExp(`^Choice ${String(position)} \\(.*bad-joke\\.json\\):`),
      );
    }

    const singleBad = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      badJson,
    ]);
    expect(singleBad.causeCode).toBe("DOMAIN_CONCEPT_UNREADABLE");
    expect(singleBad.message).not.toMatch(/^Choice 1/);
  });

  test("same file or two files with equal Concepts are refused naming both numbers", async () => {
    const studio = skeleton();
    const first = writeNamedConcept(studio, "a.json", threeConcepts[0]);
    const copy = writeNamedConcept(studio, "b.json", threeConcepts[0]);
    const third = writeNamedConcept(studio, "c.json", threeConcepts[2]);

    const sameFile = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      first,
      "--concept",
      third,
      "--concept",
      first,
    ]);
    expect(sameFile.causeCode).toBe("DOMAIN_CONCEPT_UNREADABLE");
    expect(sameFile.message).toContain("same Concept file");
    expect(sameFile.message).toContain("1");
    expect(sameFile.message).toContain("3");

    const equalContent = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      third,
      "--concept",
      first,
      "--concept",
      copy,
    ]);
    expect(equalContent.causeCode).toBe("DOMAIN_CONCEPT_UNREADABLE");
    expect(equalContent.message).toContain("same Concept.");
    expect(equalContent.message).toContain("2");
    expect(equalContent.message).toContain("3");
  });

  test("changing the picked file or swapping two files after Plan refuses the old yes with no Run record", async () => {
    const studio = skeleton();
    const first = writeNamedConcept(studio, "c1.json", threeConcepts[0]);
    const second = writeNamedConcept(studio, "c2.json", threeConcepts[2]);
    const planned = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      first,
      "--concept",
      second,
      "--archetype",
      "beach-ink",
    ]);
    expect(planned.causeCode).toBe("SUCCESS_UNCHANGED");
    const choices = listIn(planned.data, "choices");
    const pickTwo = stringListIn(choices[1], "yesCommand");

    writeFileSync(
      second,
      JSON.stringify({ ...threeConcepts[2], caption: "Edited caption." }),
    );
    const mutated = await studio.run(pickTwo);
    expect(mutated.causeCode).toBe("DOMAIN_YES_MISMATCH");
    expect(existsSync(studio.stateRoot)).toBe(false);
    expect(studio.fakes.imageStudio.calls).toEqual([]);

    writeFileSync(first, JSON.stringify(threeConcepts[2]));
    writeFileSync(second, JSON.stringify(threeConcepts[0]));
    const swapped = await studio.run(pickTwo);
    expect(swapped.causeCode).toBe("DOMAIN_YES_MISMATCH");
    expect(existsSync(studio.stateRoot)).toBe(false);
    expect(studio.fakes.imageStudio.calls).toEqual([]);
  });
});
