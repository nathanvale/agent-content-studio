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

  test("enforces 300-char text limits on both sides for wordplay.phrase, obvious and surprise", async () => {
    const studio = skeleton();
    const fields = ["phrase", "obvious", "surprise"] as const;
    for (const field of fields) {
      const okWord = "a".repeat(300);
      const okPath = writeConcept(studio, {
        ...punConcept,
        caption: field === "phrase" ? okWord : punConcept.caption,
        joke: {
          ...punConcept.joke,
          wordplay: { ...punConcept.joke.wordplay, [field]: okWord },
        },
      });
      const accepted = await studio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        okPath,
        "--archetype",
        "dry-pun",
      ]);
      expect(accepted.causeCode, `${field} at 300`).toBe("SUCCESS_UNCHANGED");

      const overWord = "a".repeat(301);
      const overPath = writeConcept(studio, {
        ...punConcept,
        caption: field === "phrase" ? overWord : punConcept.caption,
        joke: {
          ...punConcept.joke,
          wordplay: { ...punConcept.joke.wordplay, [field]: overWord },
        },
      });
      const refused = await studio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        overPath,
        "--archetype",
        "dry-pun",
      ]);
      expect(refused.causeCode, `${field} at 301`).toBe(
        "DOMAIN_CONCEPT_UNREADABLE",
      );
      expect(refused.message, `${field} at 301`).toContain(`wordplay.${field}`);
    }
  });

  test("repairs for recipient-only target and unknown field name joke as needed by a Lens, and following them leads to a Plan", async () => {
    const studio = skeleton();
    const recipientOnlyPath = writeConcept(studio, {
      ...dryConcept,
      joke: { ...dryConcept.joke, target: ["recipient"] },
    });
    const recipientRefused = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      recipientOnlyPath,
      "--archetype",
      "dry-wit",
    ]);
    expect(recipientRefused.causeCode).toBe("DOMAIN_CONCEPT_UNREADABLE");
    expect(recipientRefused.message).toContain("joke");
    expect(recipientRefused.repairAction).toContain("joke");
    expect(recipientRefused.repairAction).toContain("Lens");

    const fixedTargetPath = writeConcept(studio, {
      ...dryConcept,
      joke: { ...dryConcept.joke, target: ["situation"] },
    });
    expect(
      await studio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        fixedTargetPath,
        "--archetype",
        "dry-wit",
      ]),
    ).toMatchObject({ causeCode: "SUCCESS_UNCHANGED" });

    const unknownFieldPath = writeConcept(studio, {
      ...dryConcept,
      unexpected: "extra",
    });
    const unknownRefused = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      unknownFieldPath,
      "--archetype",
      "dry-wit",
    ]);
    expect(unknownRefused.causeCode).toBe("DOMAIN_CONCEPT_UNREADABLE");
    expect(unknownRefused.message).toContain('"joke"');
    expect(unknownRefused.message).toContain("Lens");
    expect(unknownRefused.repairAction).toContain("joke");
    expect(unknownRefused.repairAction).toContain("Lens");

    const fixedUnknownPath = writeConcept(studio, dryConcept);
    expect(
      await studio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        fixedUnknownPath,
        "--archetype",
        "dry-wit",
      ]),
    ).toMatchObject({ causeCode: "SUCCESS_UNCHANGED" });

    const help = await studio.runPlain(["meme", "make", "plan", "--help"]);
    expect(help.stdout).toContain("joke");
    expect(help.stdout).toContain("Lens");
  });

  test("joke refusals cut long echoed values with shortValueOf while phrase refusals keep the whole phrase", async () => {
    const studio = skeleton();
    const longText = "x".repeat(60);
    const cutText = `${JSON.stringify(longText).slice(0, 40)}...`;
    const cutCases: readonly [string, Record<string, unknown>][] = [
      ["unknown target value", { ...dryConcept.joke, target: [longText] }],
      ["unknown joke field", { ...dryConcept.joke, [longText]: "nope" }],
      [
        "unknown wordplay field",
        {
          ...punConcept.joke,
          wordplay: { ...punConcept.joke.wordplay, [longText]: "nope" },
        },
      ],
    ];
    for (const [label, joke] of cutCases) {
      const path = writeConcept(studio, { ...madeUpConcept, joke });
      const refused = await studio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        path,
      ]);
      expect(refused.causeCode, label).toBe("DOMAIN_CONCEPT_UNREADABLE");
      expect(refused.message, label).toContain(cutText);
      expect(refused.message, label).not.toContain(longText);
    }

    const longPhrase = "toast ".repeat(15).trim();
    const phrasePath = writeConcept(studio, {
      ...punConcept,
      joke: {
        ...punConcept.joke,
        wordplay: { ...punConcept.joke.wordplay, phrase: longPhrase },
      },
    });
    const phraseRefused = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      phrasePath,
      "--archetype",
      "dry-pun",
    ]);
    expect(phraseRefused.causeCode).toBe("DOMAIN_JOKE_INVALID");
    expect(phraseRefused.message).toContain(longPhrase);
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

  test("Plan with no Lens says no Lens was picked; Plan with Lens lists only style Archetypes and says exactly what was checked", async () => {
    const studio = skeleton();
    const plain = await planMeme(studio, madeUpConcept);
    expect(plain.plan.message).toContain(
      "No style was picked. Available Archetypes: beach-ink, beach-paper.",
    );
    expect(plain.plan.message).not.toContain("dry-pun");
    expect(plain.plan.message).not.toContain("dry-wit");
    expect(plain.plan.message).toContain(
      "No Lens was picked, so the joke was not checked.",
    );

    const withDelivery = await planMeme(studio, dryConcept, [
      "--archetype",
      "dry-wit",
    ]);
    expect(withDelivery.plan.message).toContain(
      "No style was picked. Available Archetypes: beach-ink, beach-paper.",
    );
    expect(withDelivery.plan.message).toContain(
      "Checked: the joke note's parts and the caption's word count.",
    );
    expect(withDelivery.plan.message).not.toContain("Lens rules");
    expect(withDelivery.plan.message).not.toContain("avoid");
    expect(withDelivery.plan.message).not.toContain("phrase");
    expect(withDelivery.plan.message.toLowerCase()).not.toContain("funny");
    expect(withDelivery.plan.message.toLowerCase()).not.toContain("humour");
    expect(withDelivery.plan.message.toLowerCase()).not.toContain("humor");

    const withTrick = await planMeme(studio, punConcept, [
      "--archetype",
      "dry-pun",
    ]);
    expect(withTrick.plan.message).toContain(
      "No style was picked. Available Archetypes: beach-ink, beach-paper.",
    );
    expect(withTrick.plan.message).toContain(
      "Checked: the joke note's parts, the caption's word count and the phrase.",
    );
    expect(withTrick.plan.message).not.toContain("Lens rules");
    expect(withTrick.plan.message).not.toContain("avoid");
    expect(withTrick.plan.message.toLowerCase()).not.toContain("funny");
  });
});
