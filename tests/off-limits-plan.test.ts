import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import beachDayPack from "../packs/beach-day@1.json" with { type: "json" };
import { builtInPacks } from "../src/commands/settings.ts";
import {
  planMeme,
  planPromoteMeme,
  setTestSpendingCap,
  textIn,
  writeConcept,
} from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";

const secretSubject = "zephyrwaltz";
const companionSecret = "quasarpolka";

function fieldIn(value: unknown, key: string): unknown {
  return Reflect.get(Object(value), key);
}

function writeUserSettings(stateRoot: string, raw: string): void {
  mkdirSync(stateRoot, { recursive: true });
  writeFileSync(join(stateRoot, "settings.json"), raw);
}

function collectFiles(root: string): readonly string[] {
  if (!existsSync(root)) return [];
  const found: string[] = [];
  for (const entry of readdirSync(root)) {
    const full = join(root, entry);
    const stat = statSync(full);
    if (stat.isDirectory()) found.push(...collectFiles(full));
    else found.push(full);
  }
  return found;
}

export function findSubjectLeak(
  needle: string,
  outputs: readonly string[],
  stateRoot: string,
  extraTexts: readonly string[] = [],
): readonly string[] {
  const lowered = needle.toLowerCase();
  const hits: string[] = [];
  for (let index = 0; index < outputs.length; index += 1) {
    if ((outputs[index] ?? "").toLowerCase().includes(lowered))
      hits.push(`output[${String(index)}]`);
  }
  for (let index = 0; index < extraTexts.length; index += 1) {
    if ((extraTexts[index] ?? "").toLowerCase().includes(lowered))
      hits.push(`extra[${String(index)}]`);
  }
  for (const file of collectFiles(stateRoot)) {
    if (file.endsWith("settings.json")) continue;
    const text = readFileSync(file, "latin1");
    if (text.toLowerCase().includes(lowered)) hits.push(file);
  }
  return hits;
}

const cleanConcept = {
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

describe("off-limits field matching, property class checks, and Pack addition", () => {
  test("privacy scanner positive control detects a planted subject", () => {
    const studio = skeleton();
    const hits = findSubjectLeak(
      secretSubject,
      [`leaked ${secretSubject} here`],
      studio.stateRoot,
    );
    expect(hits).toEqual(["output[0]"]);
  });

  test("matches a made-up subject in every Concept field, warns without refusing, and leaks no private subject or offLimits record", async () => {
    const cases: readonly {
      readonly expectedField: string;
      readonly concept: unknown;
    }[] = [
      {
        expectedField: "caption",
        concept: {
          ...cleanConcept,
          caption: `Too much ${secretSubject}. It was toast.`,
        },
      },
      {
        expectedField: "scene",
        concept: {
          ...cleanConcept,
          scene: `A crab beside ${secretSubject} on a towel.`,
        },
      },
      {
        expectedField: "why",
        concept: {
          ...cleanConcept,
          why: `Mentions ${secretSubject} in why.`,
        },
      },
      {
        expectedField: "joke.claims",
        concept: {
          ...cleanConcept,
          joke: {
            ...cleanConcept.joke,
            claims: `The picnic was ${secretSubject}.`,
          },
        },
      },
      {
        expectedField: "joke.shows",
        concept: {
          ...cleanConcept,
          joke: {
            ...cleanConcept.joke,
            shows: `A ${secretSubject} relaxing on sand.`,
          },
        },
      },
      {
        expectedField: "joke.benign",
        concept: {
          ...cleanConcept,
          joke: {
            ...cleanConcept.joke,
            benign: `Kind joke about ${secretSubject}.`,
          },
        },
      },
      {
        expectedField: "joke.wordplay.phrase",
        concept: {
          ...cleanConcept,
          caption: `The picnic was ${secretSubject} today.`,
          joke: {
            ...cleanConcept.joke,
            wordplay: {
              ...cleanConcept.joke.wordplay,
              phrase: secretSubject,
            },
          },
        },
      },
      {
        expectedField: "joke.wordplay.obvious",
        concept: {
          ...cleanConcept,
          joke: {
            ...cleanConcept.joke,
            wordplay: {
              ...cleanConcept.joke.wordplay,
              obvious: `means ${secretSubject}`,
            },
          },
        },
      },
      {
        expectedField: "joke.wordplay.surprise",
        concept: {
          ...cleanConcept,
          joke: {
            ...cleanConcept.joke,
            wordplay: {
              ...cleanConcept.joke.wordplay,
              surprise: `shows ${secretSubject}`,
            },
          },
        },
      },
    ];

    for (const entry of cases) {
      const studio = skeleton();
      writeUserSettings(
        studio.stateRoot,
        JSON.stringify({ "off-limits": [secretSubject, companionSecret] }),
      );
      const { plan, yes } = await planMeme(studio, entry.concept, [
        "--archetype",
        "dry-pun",
        "--archetype",
        "beach-ink",
      ]);
      const offLimits = fieldIn(plan.data, "offLimits");
      expect(fieldIn(offLimits, "status"), entry.expectedField).toBe("match");
      expect(fieldIn(offLimits, "fields"), entry.expectedField).toContain(
        entry.expectedField,
      );
      expect(plan.message, entry.expectedField).toContain(entry.expectedField);
      expect(plan.message, entry.expectedField).toContain("off-limits");
      expect(plan.message, entry.expectedField).toContain("decide");
      expect(plan.message, entry.expectedField).not.toContain(secretSubject);

      await setTestSpendingCap(studio.stateRoot);
      const made = await studio.run(yes);
      expect(made.causeCode, entry.expectedField).toBe("SUCCESS_COMPLETED");
      const promote = await planPromoteMeme(
        studio,
        `art-${textIn(plan.data, "run")}`,
      );
      expect(await studio.run(promote.yes)).toMatchObject({
        causeCode: "SUCCESS_COMPLETED",
      });
      const keepTexts = studio.fakes.keep.puts.flatMap((copy) =>
        copy.files.map((file) => new TextDecoder().decode(file.bytes)),
      );
      expect(
        findSubjectLeak(
          companionSecret,
          studio.outputs,
          studio.stateRoot,
          keepTexts,
        ),
        entry.expectedField,
      ).toEqual([]);
      expect(
        findSubjectLeak("offLimits", [], studio.stateRoot, keepTexts),
        entry.expectedField,
      ).toEqual([]);
    }
  });

  test("generated class of case, punctuation, apostrophe and part-word variants matches whole words only", async () => {
    const words = ["crab", "hat"];
    const separators = [" ", ", ", "!\n", " - ", " ("];
    const apostrophes = ["'", "\u2019", "\uff07", ""];
    for (const sep of separators) {
      for (const apos of apostrophes) {
        const subject = `${words[0]}${apos}s ${words[1]}`;
        const upperText = `Look at ${words[0]?.toUpperCase()}${apos}S${sep}${words[1]?.toUpperCase()}!`;
        const studio = skeleton();
        writeUserSettings(
          studio.stateRoot,
          JSON.stringify({ "off-limits": [subject] }),
        );
        const { plan } = await planMeme(studio, {
          ...cleanConcept,
          joke: undefined,
          items: undefined,
          caption: upperText,
          scene: "A quiet wide beach.",
          why: "Simple joke.",
        });
        expect(
          fieldIn(plan.data, "offLimits"),
          `${subject} vs ${upperText}`,
        ).toEqual({
          status: "match",
          fields: ["caption"],
        });
      }
    }

    for (const partWord of [
      "crabs hats",
      "mycrabs hat",
      "hat crabs",
      "toaster",
    ]) {
      const studio = skeleton();
      writeUserSettings(
        studio.stateRoot,
        JSON.stringify({ "off-limits": ["crab's hat", "toast"] }),
      );
      const { plan } = await planMeme(studio, {
        ...cleanConcept,
        joke: undefined,
        items: undefined,
        caption: partWord,
        scene: "A quiet wide beach.",
        why: "Simple joke.",
      });
      expect(fieldIn(plan.data, "offLimits"), partWord).toEqual({
        status: "no-match",
      });
    }

    for (const [label, hiddenWord] of [
      ["soft hyphen", "It was to\u00adast."],
      ["zero-width space", "It was to\u200bast."],
      ["fullwidth apostrophe", "Look at crab\uff07s hat."],
    ] as const) {
      const studio = skeleton();
      writeUserSettings(
        studio.stateRoot,
        JSON.stringify({ "off-limits": ["crab's hat", "toast"] }),
      );
      const { plan } = await planMeme(studio, {
        ...cleanConcept,
        joke: undefined,
        items: undefined,
        caption: hiddenWord,
        scene: "A quiet wide beach.",
        why: "Simple joke.",
      });
      expect(fieldIn(plan.data, "offLimits"), label).toEqual({
        status: "match",
        fields: ["caption"],
      });
    }
  });

  test("a meme Pack may add off-limits, joins with user list, and invalid Pack off-limits is refused", async () => {
    const packSubject = "sunburn";
    const packsWithOffLimits = builtInPacks.map((pack) =>
      pack === beachDayPack
        ? {
            ...beachDayPack,
            settings: {
              ...beachDayPack.settings,
              "off-limits": [packSubject],
            },
          }
        : pack,
    );
    const studio = skeleton({ packs: packsWithOffLimits });
    const { plan } = await planMeme(
      studio,
      {
        ...cleanConcept,
        scene: `A crab with ${packSubject} on a towel.`,
      },
      ["--archetype", "dry-pun", "--archetype", "beach-ink"],
    );
    expect(fieldIn(plan.data, "offLimits")).toEqual({
      status: "match",
      fields: ["scene"],
    });

    const badPackStudio = skeleton({
      packs: builtInPacks.map((pack) =>
        pack === beachDayPack
          ? {
              ...beachDayPack,
              settings: { ...beachDayPack.settings, "off-limits": [] },
            }
          : pack,
      ),
    });
    const badPath = writeConcept(badPackStudio, cleanConcept);
    const refused = await badPackStudio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      badPath,
      "--archetype",
      "beach-ink",
    ]);
    expect(refused.causeCode).toBe("DOMAIN_PACK_UNREADABLE");

    const symbolPackStudio = skeleton({
      packs: builtInPacks.map((pack) =>
        pack === beachDayPack
          ? {
              ...beachDayPack,
              settings: {
                ...beachDayPack.settings,
                "off-limits": [packSubject, "\ud83c\udf5e"],
              },
            }
          : pack,
      ),
    });
    const symbolPackPath = writeConcept(symbolPackStudio, cleanConcept);
    const symbolPackRefused = await symbolPackStudio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      symbolPackPath,
      "--archetype",
      "beach-ink",
    ]);
    expect(symbolPackRefused.causeCode).toBe("DOMAIN_PACK_UNREADABLE");
    expect(symbolPackRefused.message).toContain("letter or number");
    expect(symbolPackRefused.message).not.toContain("\ud83c\udf5e");
    expect(symbolPackRefused.message).not.toContain(packSubject);
  });
});
