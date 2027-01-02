import { describe, expect, test } from "bun:test";
import {
  readableCandidateNames,
  readableInfographicBaseNameOf,
} from "../src/keep/readable/rules.ts";

describe("infographic readable copy naming rules", () => {
  test("generated headings and key messages always produce a 1-line safe PNG file name ending with infographic (date).png or Infographic (date).png", () => {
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
      "?",
      "!",
      "-",
      "'",
      "#",
      "*",
      "_",
      "`",
      "[",
      "]",
      "(",
      ")",
      "\u0000",
      "\u001f",
      "\u007f",
      "\u2028",
      "tides ",
      "crabs ",
      "infographic ",
      "INFOGRAPHIC ",
    ];
    let seed = 4242;
    const nextInt = (bound: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % bound;
    };
    const pairs: [string, string][] = [
      ["", ""],
      ["   ", "   "],
      ["# ...", "..."],
      ["# /: \\\n\t\u0000", "/:\\\n\t\u0000"],
      ["# Tides.", "Low tide."],
      ["# Tides?", "Low tide?"],
      ["# Tides!", "Low tide!"],
      ["# Tides?!.", "Low tide."],
      ["# Infographic", "Low tide."],
      ["# INFOGRAPHIC", "Low tide."],
      ["# Tides infographic", "Low tide."],
      ["# Tides INFOGRAPHIC", "Low tide."],
      ["# Tides Infographic.", "Low tide."],
      [`# ${"Dr. ".repeat(30)}`, "Low tide."],
      [`# ${"superlongsinglewordwithoutanyspaces".repeat(4)}`, "Low tide."],
      ["```\n# Inside fence\n```\nBody only.", "Low tide is best."],
      ["~~~\n# Inside tilde fence\n~~~\n# Outside heading", "Low tide."],
      ["# *Bold* and `code` and [link](https://example.com) ###", "Low tide."],
    ];
    for (let index = 0; index < 150; index += 1) {
      const noteLen = nextInt(50);
      const msgLen = nextInt(50);
      let heading = "";
      for (let pos = 0; pos < noteLen; pos += 1) {
        heading += alphabet[nextInt(alphabet.length)] ?? "";
      }
      let keyMessage = "";
      for (let pos = 0; pos < msgLen; pos += 1) {
        keyMessage += alphabet[nextInt(alphabet.length)] ?? "";
      }
      const noteText =
        nextInt(3) === 0 ? heading : `# ${heading}\n\nSome note text.\n`;
      pairs.push([noteText, keyMessage]);
    }
    const day = "2026-12-24";
    for (const [noteText, keyMessage] of pairs) {
      const base = readableInfographicBaseNameOf({ noteText, keyMessage });
      const file = readableCandidateNames(base, day)[0] ?? "";
      expect(base.length).toBeGreaterThanOrEqual(1);
      expect(base.length).toBeLessThanOrEqual(80);
      expect(base.startsWith(".")).toBe(false);
      expect(base.endsWith(".")).toBe(false);
      expect(base.startsWith(" ")).toBe(false);
      expect(base.endsWith(" ")).toBe(false);
      expect(base.isWellFormed()).toBe(true);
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
      expect(file).toMatch(
        /(?: infographic|^Infographic) \(2026-12-24\)\.png$/,
      );
      expect(file).not.toMatch(/[.?!] infographic \(/);
    }
  });

  test.each(["[", "?!", "#", "`", "*a"])(
    "a heading of 200,000 %p marks is named at once",
    (mark) => {
      const started = performance.now();
      readableInfographicBaseNameOf({
        noteText: `# ${mark.repeat(200_000)}\n`,
        keyMessage: "Low tide is best.",
      });
      expect(performance.now() - started).toBeLessThan(1_000);
    },
  );

  test.each([
    [
      "uses the first level 1 Markdown heading",
      "# Tides\n\nLow tide shows rock pools.\n",
      "Low tide is the best time to look for crabs.",
      "Tides infographic",
    ],
    [
      "ignores level 2 headings and headings inside backtick fences",
      "## Overview\n```md\n# Fenced heading\n```\n# Rock Pools\n",
      "Low tide is the best time to look for crabs.",
      "Rock Pools infographic",
    ],
    [
      "ignores headings inside tilde fences",
      "~~~\n# Tilde fenced\n~~~\n# Crabs\n",
      "Low tide is the best time to look for crabs.",
      "Crabs infographic",
    ],
    [
      "removes trailing # marks, emphasis, inline code and link marks",
      "# *Low* **Tide** `rock_pools` in [the cove](https://example.com) ###  \n",
      "Fallback key message.",
      "Low Tide rock_pools in the cove infographic",
    ],
    [
      "falls back to key message when the note has no level 1 heading",
      "## Just a subheading\nCrabs hide under rocks.\n",
      "Low tide is the best time to look for crabs.",
      "Low tide is the best time to look for crabs infographic",
    ],
    [
      "does not add infographic twice in any case",
      "# Tides INFOGRAPHIC\n",
      "Fallback.",
      "Tides infographic",
    ],
    [
      "does not leave a dot, question mark or exclamation mark before infographic",
      "# Why look for crabs?!\n",
      "Fallback.",
      "Why look for crabs infographic",
    ],
    [
      "strips a trailing period before infographic",
      "# Tides.\n",
      "Fallback.",
      "Tides infographic",
    ],
    [
      "keeps the whole name before the date within 80 characters without cutting off infographic",
      `# ${"crab ".repeat(20)}pools\n`,
      "Fallback.",
      `${"crab ".repeat(13).trim()} infographic`,
    ],
    [
      "falls back to Infographic when nothing usable is left",
      "# /: \\\n",
      "...",
      "Infographic",
    ],
    [
      "reads a heading after a byte order mark",
      "\uFEFF# Tides\n",
      "Low tide is best.",
      "Tides infographic",
    ],
    [
      "does not double infographic when a long title is cut just after it",
      `# ${"crab ".repeat(10)}infographic ${"seaweed ".repeat(5)}\n`,
      "Low tide is best.",
      `${"crab ".repeat(10)}infographic`,
    ],
    [
      "keeps underscores inside a word",
      "# rock_pool_map\n",
      "Low tide is best.",
      "rock_pool_map infographic",
    ],
    [
      "a bare Infographic heading becomes Infographic without doubling",
      "# Infographic\n",
      "Low tide is best.",
      "Infographic",
    ],
  ])("%s", (_label, noteText, keyMessage, expected) => {
    expect(readableInfographicBaseNameOf({ noteText, keyMessage })).toBe(
      expected,
    );
  });
});
