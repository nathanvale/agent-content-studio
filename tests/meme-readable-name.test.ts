import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { uuidFrom } from "../src/commands/uuid.ts";
import {
  readableBaseNameOf,
  readableCandidateNames,
  readableYesSha256,
} from "../src/keep/readable/rules.ts";
import { madeUpConcept, planMeme, setTestSpendingCap } from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";

describe("readable copy naming rules", () => {
  test("generated captions always produce a 1-line safe PNG file name ending with the date", () => {
    const alphabet = [
      "a",
      "B",
      "7",
      " ",
      "\t",
      "\n",
      "\r",
      "/",
      ":",
      "\\",
      ".",
      "-",
      "'",
      "!",
      "\u0000",
      "\u001f",
      "\u007f",
      "\u2028",
      "beach ",
      "umbrella ",
    ];
    let seed = 1337;
    const nextInt = (bound: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % bound;
    };
    const cases: string[] = [
      "",
      "   ",
      "...",
      "/:\\\n\t\u0000",
      ".leading.and.trailing.",
      "Dr. ".repeat(30),
      "superlongsinglewordwithoutanyspaces".repeat(4),
      "Beach/umbrella:in\\rain\nsecond line",
    ];
    for (let index = 0; index < 120; index += 1) {
      const length = nextInt(45);
      let caption = "";
      for (let pos = 0; pos < length; pos += 1) {
        caption += alphabet[nextInt(alphabet.length)] ?? "";
      }
      cases.push(caption);
    }
    const day = "2026-12-24";
    for (const caption of cases) {
      const base = readableBaseNameOf({ caption });
      const file = readableCandidateNames(base, day)[0] ?? "";
      expect(base.length).toBeGreaterThanOrEqual(1);
      expect(base.length).toBeLessThanOrEqual(80);
      expect(base.startsWith(".")).toBe(false);
      expect(base.endsWith(".")).toBe(false);
      expect(base.startsWith(" ")).toBe(false);
      expect(base.endsWith(" ")).toBe(false);
      expect(file).not.toMatch(/[/:\\]/);
      expect(
        [...file].some((ch) => {
          const code = ch.charCodeAt(0);
          return (
            code <= 0x1f ||
            (code >= 0x7f && code <= 0x9f) ||
            code === 0x2028 ||
            code === 0x2029
          );
        }),
      ).toBe(false);
      expect(file.endsWith(` (${day}).png`)).toBe(true);
    }
  });
});

describe("readable copy names and yes, case by case", () => {
  test.each([
    [
      "a long caption is cut between words",
      `${"beach ".repeat(13)}umbrella`,
      "beach ".repeat(13).trim(),
    ],
    [
      "an emoji is never cut in half",
      `x${"\u{1f3d6}".repeat(60)}`,
      `x${"\u{1f3d6}".repeat(39)}`,
    ],
    [
      "a joined emoji is never cut apart",
      `${"x".repeat(78)}\u{1f3d6}\ufe0f`,
      "x".repeat(78),
    ],
    [
      "half an emoji in the caption becomes a space",
      "low\ud83ctide",
      "low tide",
    ],
    [
      "a dash at the start stays",
      "-40 and still smiling",
      "-40 and still smiling",
    ],
  ])("%s", (_label, caption, expected) => {
    const base = readableBaseNameOf({ caption });
    expect(base).toBe(expected);
    expect(base.isWellFormed()).toBe(true);
  });

  test("the yes changes with the Keep copy, the folder or the file name", () => {
    const shown = {
      contentHash: "a".repeat(64),
      folder: "made-up-memes-folder-01",
      fileName: "Beach umbrella meme (2026-12-24).png",
    };
    const yes = readableYesSha256(shown);
    const others = [
      { ...shown, contentHash: "b".repeat(64) },
      { ...shown, folder: "made-up-memes-folder-02" },
      { ...shown, fileName: "Beach umbrella meme v2 (2026-12-24).png" },
    ].map(readableYesSha256);
    expect(new Set([yes, ...others]).size).toBe(4);
  });
});

describe("Concept name validation and request fingerprint isolation", () => {
  test.each([
    ["empty string", ""],
    ["spaces only", "   "],
    ["newline", "Beach\numbrella"],
    ["control character", "Beach\u0007umbrella"],
    ["forward slash", "Beach/umbrella"],
    ["colon", "Beach: umbrella"],
    ["backslash", "Beach\\umbrella"],
    ["leading dot", ".Beach umbrella"],
    ["trailing dot", "Beach umbrella."],
    ["leading space", " Beach umbrella"],
    ["trailing space", "Beach umbrella "],
    ["over 80 characters", "a".repeat(81)],
    ["half an emoji", "Beach \ud83c umbrella"],
  ])(
    "meme make plan refuses an unsafe Concept name: %s",
    async (_label, badName) => {
      const studio = skeleton();
      const path = join(studio.home, "bad-concept.json");
      writeFileSync(path, JSON.stringify({ ...madeUpConcept, name: badName }));
      const refused = await studio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        path,
      ]);
      expect(refused.causeCode).toBe("DOMAIN_CONCEPT_UNREADABLE");
      expect(refused.message).toContain("name");
    },
  );

  test("Concept name is never sent to the image Studio and never changes the request fingerprint", async () => {
    const random = new Uint8Array(10);
    random[9] = 1;
    const fixedRun = `run-${uuidFrom(Date.parse("2026-12-24T01:00:00Z"), random)}`;
    const studio = skeleton({ runKey: () => fixedRun });
    await setTestSpendingCap(studio.stateRoot);
    const withoutName = await planMeme(studio, madeUpConcept);
    const withName = await planMeme(studio, {
      ...madeUpConcept,
      name: "Beach umbrella meme",
    });
    expect(withName.fingerprint).toBe(withoutName.fingerprint);
    const made = await studio.run(withName.yes);
    expect(made.causeCode, made.message).toBe("SUCCESS_COMPLETED");
    expect(JSON.stringify(studio.fakes.imageStudio.sent)).not.toContain(
      "Beach umbrella meme",
    );
  });
});
