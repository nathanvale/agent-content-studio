import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { madeUpOutline, outlineStudio } from "./support/infographic.ts";

const [takeaway] = madeUpOutline.takeaways;
const withTakeaway = (changes: object) => ({
  ...madeUpOutline,
  takeaways: [{ ...takeaway, ...changes }],
});
const words = (count: number) => Array<string>(count).fill("crab").join(" ");
const unusable = "Takeaway 1 of the Outline cannot be used:";
const lineList =
  'Give "lines" as a list of line numbers in the note, counted from 1, or leave it out.';

const refusals: readonly (readonly [string, unknown, string])[] = [
  [
    "no key message",
    { ...madeUpOutline, keyMessage: undefined },
    'The Outline has no key message. Give it "keyMessage": one line of 1 to 300 characters.',
  ],
  [
    "no layout",
    { ...madeUpOutline, layout: " " },
    'The Outline has no layout. Give it "layout": one line of 1 to 300 characters.',
  ],
  [
    "no takeaways",
    { ...madeUpOutline, takeaways: [] },
    'The Outline has no takeaways. Give it "takeaways": a list of 1 to 3.',
  ],
  [
    "takeaways that are not a list",
    { ...madeUpOutline, takeaways: "crabs" },
    'The Outline has no takeaways. Give it "takeaways": a list of 1 to 3.',
  ],
  [
    "four takeaways",
    { ...madeUpOutline, takeaways: Array(4).fill(takeaway) },
    "The Outline has 4 takeaways. Keep the 3 that matter most.",
  ],
  [
    "a takeaway with no words",
    withTakeaway({ words: "" }),
    `${unusable} it has no words. Give it "words": one line of 1 to 300 characters.`,
  ],
  [
    "a takeaway of 15 words",
    withTakeaway({ words: words(15) }),
    `${unusable} it has 15 words. Shorten it to at most 14 words.`,
  ],
  [
    "a takeaway with no picture described",
    withTakeaway({ picture: undefined }),
    `${unusable} it has no picture described. Give it "picture", what to draw for it: one line of 1 to 300 characters.`,
  ],
  [
    "an empty line of the note",
    withTakeaway({ lines: [4, 2] }),
    `${unusable} it names line 2, which is empty in the note. Name the line of the note that holds this point.`,
  ],
  [
    "a line past the end of the note",
    withTakeaway({ lines: [5] }),
    `${unusable} it names line 5, but the note has 4 lines. ${lineList}`,
  ],
  [
    "line 0",
    withTakeaway({ lines: [0] }),
    `${unusable} "lines" holds something that is not a line number. ${lineList}`,
  ],
  [
    "half a line",
    withTakeaway({ lines: [1.5] }),
    `${unusable} "lines" holds something that is not a line number. ${lineList}`,
  ],
  [
    "a line given as text",
    withTakeaway({ lines: ["4"] }),
    `${unusable} "lines" holds something that is not a line number. ${lineList}`,
  ],
  [
    "lines that are not a list",
    withTakeaway({ lines: 4 }),
    `${unusable} "lines" is not a list. ${lineList}`,
  ],
  [
    "a field an Outline does not have",
    { ...madeUpOutline, title: "Crabs" },
    'The Outline has the field "title", which an Outline does not have. Write one JSON object with only keyMessage, takeaways, layout.',
  ],
  [
    "a field a takeaway does not have",
    withTakeaway({ colour: "red" }),
    `${unusable} it has the field "colour", which a takeaway does not have. Give each takeaway only words, picture, lines.`,
  ],
];

test.each(refusals)(
  "an Outline with %s is refused with its own message, and the Studio is asked nothing",
  async (_label, outline, message) => {
    const { plan, asked } = outlineStudio(outline);
    expect(await plan()).toMatchObject({
      causeCode: "DOMAIN_OUTLINE_INVALID",
      message,
      data: null,
    });
    expect(asked).toEqual([]);
  },
);

test("the message names which takeaway is wrong", async () => {
  const { plan } = outlineStudio({
    ...madeUpOutline,
    takeaways: [takeaway, takeaway, { ...takeaway, words: words(20) }],
  });
  expect((await plan()).message).toStartWith("Takeaway 3 of the Outline");
});

test("three takeaways of 14 words are accepted, whatever the spacing", async () => {
  const { plan, asked } = outlineStudio({
    ...madeUpOutline,
    takeaways: Array(3).fill({ ...takeaway, words: `  ${words(14)}  ` }),
  });
  expect((await plan()).causeCode).toBe("SUCCESS_UNCHANGED");
  expect(asked).toHaveLength(1);
});

test("lines are counted the same whichever line ending the note uses", async () => {
  for (const ending of ["\n", "\r\n", "\r"]) {
    const { home, plan } = outlineStudio(withTakeaway({ lines: [3] }));
    writeFileSync(
      join(home, "tides.md"),
      ["# Tides", "", "Crabs"].join(ending),
    );
    expect((await plan()).causeCode).toBe("SUCCESS_UNCHANGED");
    writeFileSync(
      join(home, "tides.md"),
      ["# Tides", "Crabs", ""].join(ending),
    );
    expect((await plan()).message).toContain("but the note has 2 lines");
  }
});

test("an Outline that is missing or not JSON is refused by name", async () => {
  const { home, plan, planBare } = outlineStudio();
  expect(await planBare("--outline", "gone.json")).toMatchObject({
    causeCode: "DOMAIN_OUTLINE_INVALID",
    message:
      "No Outline file at gone.json. Pass --outline with the path of an existing JSON file.",
  });
  writeFileSync(join(home, "outline.json"), "{");
  expect(await plan()).toMatchObject({
    causeCode: "DOMAIN_OUTLINE_INVALID",
    message:
      "The Outline is not UTF-8 JSON. Save the Outline as UTF-8 JSON, then run this command again.",
  });
});
