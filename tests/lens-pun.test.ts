import { describe, expect, test } from "bun:test";
import { writeConcept } from "./support/meme.ts";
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

describe("Phrase matching and normalisation", () => {
  test("normalises capitals, punctuation, curly/straight apostrophes and line breaks, and refuses partial word or out-of-order phrase", async () => {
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
      expect(refused.message, label).toContain("was not found");
    }
  });

  test("drops every apostrophe form before NFKC, turns symbols into spaces, handles NFKC letters, and refuses symbol-only phrases by empty-phrase message", async () => {
    const studio = skeleton();
    const apostrophes: readonly [string, string][] = [
      ["U+0027", "'"],
      ["U+2018", "\u2018"],
      ["U+2019", "\u2019"],
      ["U+201B", "\u201b"],
      ["U+02BC", "\u02bc"],
      ["U+02BB", "\u02bb"],
      ["U+02B9", "\u02b9"],
      ["U+2032", "\u2032"],
      ["U+00B4", "\u00b4"],
      ["U+0060", "\u0060"],
      ["U+FF07", "\uff07"],
    ];
    for (const [label, mark] of apostrophes) {
      const path = writeConcept(studio, {
        ...punConcept,
        caption: `It${mark}s toast today.`,
        joke: {
          ...punConcept.joke,
          wordplay: { ...punConcept.joke.wordplay, phrase: "its toast" },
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

    const nfkcAndSymbolAccepted: readonly [string, string, string][] = [
      [
        "full-width NFKC",
        "\uff29\uff54 \uff57\uff41\uff53 \uff54\uff4f\uff41\uff53\uff54.",
        "it was toast",
      ],
      ["ligature NFKC", "The \ufb01sh was fine.", "fish"],
      ["caption ending in emoji", "It was toast\ud83c\udf5e", "It was toast"],
      [
        "caption ending in emoji with variation selector",
        "It was toast\u2600\ufe0f",
        "It was toast",
      ],
      ["caption with plus symbol", "It+was+toast", "It was toast"],
      ["soft hyphen inside word", "It was to\u00adast.", "It was toast"],
      ["zero-width space inside word", "It was to\u200bast.", "It was toast"],
      [
        "emoji with zero-width joiner",
        "It was toast\ud83d\udc69\u200d\ud83d\ude80",
        "It was toast",
      ],
    ];
    for (const [label, caption, phrase] of nfkcAndSymbolAccepted) {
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

    const emptyPhrases: readonly [string, string][] = [
      ["punctuation and apostrophes", "... ' ' !"],
      ["emoji only", "\ud83c\udf5e"],
      ["emoji with variation selector", "\u2600\ufe0f"],
      ["emoji with zero-width joiner", "\ud83d\udc69\u200d\ud83d\ude80"],
      ["plus symbol only", "+"],
    ];
    for (const [label, phrase] of emptyPhrases) {
      const path = writeConcept(studio, {
        ...punConcept,
        caption: "It was toast.",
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
      expect(refused.message, label).toContain("has no words left");
    }
  });
});
