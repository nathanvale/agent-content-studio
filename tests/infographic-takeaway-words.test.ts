import { describe, expect, test } from "bun:test";
import { OpenAiInfographicStudio } from "../src/image-studio/infographic-studio.ts";
import { parseOutline } from "../src/infographic/rules.ts";
import type { OutlineRequest } from "../src/infographic/rules.ts";
import { pictureProgramSetup } from "./support/picture-program-setup.ts";

function plannedFor(takeaways: OutlineRequest["takeaways"]) {
  const { studio } = pictureProgramSetup();
  const infographics = new OpenAiInfographicStudio(studio);
  const planned = infographics.plan({
    shape: "tall",
    detail: "standard",
    style: null,
    keyMessage: "Low tide is the best time to look for crabs.",
    takeaways,
    layout: "one column, top to bottom",
  });
  if (planned.kind !== "planned" || planned.sends === undefined)
    throw new Error("Expected planned infographic request.");
  return { ...planned, sends: planned.sends };
}

describe("infographic takeaway words without added quote marks", () => {
  test("multiline takeaway words are refused by the Outline parser so nothing can break out of its line", () => {
    const note = "# Tides\n\nCrabs hide under rocks.\n";
    for (const bad of [
      "Look under\nrocks",
      "Look under\r\nrocks",
      "Look under\rrocks",
    ]) {
      const parsed = parseOutline(
        {
          keyMessage: "Low tide is best.",
          layout: "one column",
          takeaways: [{ words: bad, picture: "a crab" }],
        },
        note,
      );
      expect(parsed.ok).toBe(false);
    }
  });

  test("takeaway words and pictures are on separate lines without added quote marks, and straight or curly quotes pass through unchanged", () => {
    const planned = plannedFor([
      { words: '"Start quoted', picture: "a crab at dawn" },
      { words: 'Middle "quoted" words', picture: "a rock pool" },
      { words: 'End quoted"', picture: "a sandy cove" },
    ]);
    const lines = planned.sends.prompt.split("\n");
    expect(lines).toContain('Takeaway 1 words: "Start quoted');
    expect(lines).toContain("Takeaway 1 picture: a crab at dawn");
    expect(lines).toContain('Takeaway 2 words: Middle "quoted" words');
    expect(lines).toContain("Takeaway 2 picture: a rock pool");
    expect(lines).toContain('Takeaway 3 words: End quoted"');
    expect(lines).toContain("Takeaway 3 picture: a sandy cove");

    const curly = plannedFor([
      { words: "\u201cCurly\u201d \u2018crabs\u2019", picture: "a shell" },
    ]);
    const curlyLines = curly.sends.prompt.split("\n");
    expect(curlyLines).toContain(
      "Takeaway 1 words: \u201cCurly\u201d \u2018crabs\u2019",
    );
    expect(curlyLines).toContain("Takeaway 1 picture: a shell");
  });

  test("Plan shows every fixed instruction word for word, including takeaway and caption quote rules", () => {
    const planned = plannedFor([
      { words: "Look under rocks", picture: "a crab under a rock" },
    ]);
    const instructions = planned.instructions ?? [];
    expect(instructions).toContain(
      'Letter each takeaway\'s words exactly as written after "words:", beside its own picture, without quote marks around them; draw a quote mark only where the words themselves have one, and leave the labels out of the picture.',
    );
    expect(instructions).toContain(
      "The double quotes around the caption only show where it starts and ends; leave them out of the picture.",
    );
    for (const instruction of instructions.slice(0, -1)) {
      expect(planned.sends.prompt).toContain(instruction);
    }
  });
});
