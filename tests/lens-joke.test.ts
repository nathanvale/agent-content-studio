import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { builtInArchetypes } from "../src/commands/settings.ts";
import {
  madeUpConcept,
  planMeme,
  textWith,
  writeConcept,
} from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";

const punConcept = {
  caption: "The picnic had too much sun. It was toast.",
  scene: "A slice of toast lies on a beach towel wearing sunglasses.",
  size: "1024x1536",
  why: "It was toast means finished and also a real slice of toast.",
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

const dryConcept = {
  caption: "Conditions were mostly favourable.",
  scene: "A crab sits calmly while its umbrella flies away.",
  size: "1024x1536",
  why: "Mild report against a small disaster.",
  joke: {
    claims: "The weather is fine.",
    shows: "The beach umbrella is flying upside down over the sea.",
    target: ["situation", "both"],
    benign: "A mild beach mishap everyone laughs at together.",
  },
} as const;

describe("Concept joke shape validation (with or without a Lens)", () => {
  test.each([
    ["empty target", { ...dryConcept.joke, target: [] }],
    ["recipient alone", { ...dryConcept.joke, target: ["recipient"] }],
    ["repeated target", { ...dryConcept.joke, target: ["both", "both"] }],
    ["unknown target", { ...dryConcept.joke, target: ["stranger"] }],
    ["301-char claims", { ...dryConcept.joke, claims: "a".repeat(301) }],
    ["multiline shows", { ...dryConcept.joke, shows: "line one\nline two" }],
    ["blank benign", { ...dryConcept.joke, benign: "   " }],
    ["unknown field on joke", { ...dryConcept.joke, extra: "nope" }],
    [
      "unknown field on wordplay",
      {
        ...punConcept.joke,
        wordplay: { ...punConcept.joke.wordplay, extra: "nope" },
      },
    ],
    [
      "301-char phrase",
      {
        ...punConcept.joke,
        wordplay: { ...punConcept.joke.wordplay, phrase: "a".repeat(301) },
      },
    ],
    ["null joke", null],
  ])("refuses invalid joke (%s) even with no Lens", async (label, joke) => {
    const studio = skeleton();
    const path = writeConcept(studio, { ...madeUpConcept, joke });
    const refused = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      path,
    ]);
    expect(refused.causeCode, label).toBe("DOMAIN_CONCEPT_UNREADABLE");
    expect(existsSync(studio.stateRoot), label).toBe(false);
  });

  test("accepts recipient when paired with sender or situation, and accepts 300-char joke text", async () => {
    const studio = skeleton();
    const path = writeConcept(studio, {
      ...dryConcept,
      joke: {
        ...dryConcept.joke,
        claims: "c".repeat(300),
        target: ["recipient", "sender"],
      },
    });
    const planned = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      path,
      "--archetype",
      "dry-wit",
    ]);
    expect(planned.causeCode).toBe("SUCCESS_UNCHANGED");
  });
});

describe("Lens checks in meme make plan and meme make", () => {
  test("refuses a trick with no delivery and names Archetypes that hold a delivery", async () => {
    const studio = skeleton({
      archetypes: [
        ...builtInArchetypes,
        {
          name: "pun-only",
          version: 1,
          about: "Trick without delivery.",
          packs: ["pun@1"],
        },
      ],
    });
    const path = writeConcept(studio, punConcept);
    const refused = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      path,
      "--archetype",
      "pun-only",
    ]);
    expect(refused).toMatchObject({
      causeCode: "DOMAIN_ARCHETYPE_INVALID",
      message: textWith("dry-pun, dry-wit"),
    });
    expect(existsSync(studio.stateRoot)).toBe(false);
  });

  test("requires joke when a Lens is composed, requires wordplay with a trick, and refuses wordplay with no trick", async () => {
    const studio = skeleton();
    const noJokePath = writeConcept(studio, madeUpConcept);
    expect(
      await studio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        noJokePath,
        "--archetype",
        "dry-wit",
      ]),
    ).toMatchObject({
      causeCode: "DOMAIN_JOKE_INVALID",
      message: textWith("joke"),
    });

    const dryWithoutWordplayPath = writeConcept(studio, dryConcept);
    expect(
      await studio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        dryWithoutWordplayPath,
        "--archetype",
        "dry-pun",
      ]),
    ).toMatchObject({
      causeCode: "DOMAIN_JOKE_INVALID",
      message: textWith("wordplay"),
    });

    const punWithDryOnlyPath = writeConcept(studio, punConcept);
    const extraWordplay = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      punWithDryOnlyPath,
      "--archetype",
      "dry-wit",
    ]);
    expect(extraWordplay.causeCode).toBe("DOMAIN_JOKE_INVALID");
    expect(extraWordplay.message).toContain("wordplay");
    expect(extraWordplay.message).toContain("Remove");
  });

  test("enforces caption word limit at both sides (12 accepted, 13 refused with count and limit)", async () => {
    const studio = skeleton();
    const twelveWords =
      "one two three four five six seven eight nine ten eleven twelve";
    const thirteenWords = `${twelveWords} thirteen`;

    const okPath = writeConcept(studio, {
      ...dryConcept,
      caption: `${twelveWords} --- ...`,
    });
    expect(
      await studio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        okPath,
        "--archetype",
        "dry-wit",
      ]),
    ).toMatchObject({ causeCode: "SUCCESS_UNCHANGED" });

    const overPath = writeConcept(studio, {
      ...dryConcept,
      caption: thirteenWords,
    });
    const refused = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      overPath,
      "--archetype",
      "dry-wit",
    ]);
    expect(refused.causeCode).toBe("DOMAIN_JOKE_INVALID");
    expect(refused.message).toContain("13");
    expect(refused.message).toContain("12");
  });

  test("phrase matching normalises capitals, punctuation, curly/straight apostrophes and line breaks, and refuses partial word, out-of-order, or empty phrase", async () => {
    const studio = skeleton();
    const acceptedCases: readonly [string, string, string][] = [
      [
        "capitals and punctuation",
        "THE PICNIC! IT WAS TOAST...",
        "it was toast",
      ],
      ["curly vs straight apostrophe", "It\u2019s toast today.", "it's toast"],
      ["straight vs curly apostrophe", "It's toast today.", "It\u2019s toast"],
      [
        "line break inside phrase",
        "The picnic ended.\nIt was\ntoast.",
        "It was toast",
      ],
      ["punctuation inside phrase", "Wait, it-was: toast!", "it was toast"],
    ];
    for (const [label, caption, phrase] of acceptedCases) {
      const path = writeConcept(studio, {
        ...punConcept,
        caption,
        joke: {
          ...punConcept.joke,
          wordplay: { ...punConcept.joke.wordplay, phrase },
        },
      });
      const planned = await studio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        path,
        "--archetype",
        "dry-pun",
      ]);
      expect(planned.causeCode, label).toBe("SUCCESS_UNCHANGED");
    }

    const refusedCases: readonly [string, string, string][] = [
      ["part of word (toast in toaster)", "It was a toaster.", "toast"],
      ["words out of order", "Toast was it.", "it was toast"],
      ["phrase missing", "The picnic had too much sun.", "It was toast"],
      ["phrase with no words left", "It was toast.", "... ' ' !"],
    ];
    for (const [label, caption, phrase] of refusedCases) {
      const path = writeConcept(studio, {
        ...punConcept,
        caption,
        joke: {
          ...punConcept.joke,
          wordplay: { ...punConcept.joke.wordplay, phrase },
        },
      });
      const refused = await studio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        path,
        "--archetype",
        "dry-pun",
      ]);
      expect(refused.causeCode, label).toBe("DOMAIN_JOKE_INVALID");
      expect(refused.message, label).toContain(phrase);
    }
  });

  test("property-style class test: generated captions across word counts and phrase perturbations match the rule", async () => {
    const studio = skeleton();
    const words = [
      "alpha",
      "bravo",
      "charlie",
      "delta",
      "echo",
      "foxtrot",
      "golf",
      "hotel",
      "india",
      "juliet",
      "kilo",
      "lima",
      "mike",
      "november",
    ];
    for (let count = 1; count <= 14; count += 1) {
      const caption = words.slice(0, count).join(" ");
      const path = writeConcept(studio, { ...dryConcept, caption });
      const res = await studio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        path,
        "--archetype",
        "dry-wit",
      ]);
      expect(res.causeCode, `count=${String(count)}`).toBe(
        count <= 12 ? "SUCCESS_UNCHANGED" : "DOMAIN_JOKE_INVALID",
      );
    }

    const separators = [" ", "\n", ", ", " - ", ". "];
    for (const sep of separators) {
      const caption = `First${sep}It\u2019s${sep}toast${sep}today`;
      const path = writeConcept(studio, {
        ...punConcept,
        caption,
        joke: {
          ...punConcept.joke,
          wordplay: { ...punConcept.joke.wordplay, phrase: "IT'S TOAST" },
        },
      });
      const res = await studio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        path,
        "--archetype",
        "dry-pun",
      ]);
      expect(res.causeCode, `sep=${JSON.stringify(sep)}`).toBe(
        "SUCCESS_UNCHANGED",
      );
    }
  });

  test("Plan with no Lens says no Lens was picked; Plan with Lens says parts were checked and never claims funny", async () => {
    const studio = skeleton();
    const plain = await planMeme(studio, madeUpConcept);
    expect(plain.plan.message).toContain(
      "No Lens was picked, so the joke was not checked.",
    );

    const withLens = await planMeme(studio, dryConcept, [
      "--archetype",
      "dry-wit",
    ]);
    expect(withLens.plan.message).toContain("No style was picked.");
    expect(withLens.plan.message).toContain("parts were checked");
    expect(withLens.plan.message.toLowerCase()).not.toContain("funny");
    expect(withLens.plan.message.toLowerCase()).not.toContain("humour");
    expect(withLens.plan.message.toLowerCase()).not.toContain("humor");
  });
});
