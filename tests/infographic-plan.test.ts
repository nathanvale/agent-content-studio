import { expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256Of } from "../src/keep/rules.ts";
import { noteCharacterLimit } from "./support/fakes/infographic-studio.ts";
import {
  keyMessage,
  madeUpOutline,
  noteStudio,
  noteText,
  outlineStudio,
} from "./support/infographic.ts";

const pass = ["--key-message", keyMessage];

test("the Plan for a Studio that reads the note opens with the key message, then says what it gets, the names, the cost, the copies, which Settings are rules, and the note", async () => {
  const { plan, stateRoot, asked } = noteStudio();
  const planned = await plan(...pass);
  expect(planned.causeCode).toBe("SUCCESS_UNCHANGED");
  expect(planned.message).toBe(
    'Key message: "Low tide is the best time to look for crabs." Plan: fake-note-studio gets the whole note and its name. It is a pretend Studio and draws no real picture. Nobody has looked for names or contact details in what would be sent. It costs no money. Copies that stay with fake-note-studio: the note (delete it at https://studio.example/notes); the picture (delete it at https://studio.example/pictures). fake-note-studio always follows: shape, detail. Source: tides.md. Settings: tall, standard detail, no style picked, no focus. Nothing was sent, and nothing is until you say yes with infographic make.',
  );
  const fingerprint = String(Reflect.get(Object(planned.data), "fingerprint"));
  expect(fingerprint).toMatch(/^[0-9a-f]{64}$/);
  expect(planned.data).toEqual({
    run: "run-test-1",
    fingerprint,
    yesCommand: [
      "infographic",
      "make",
      "--source",
      "tides.md",
      "--key-message",
      keyMessage,
      "--shape",
      "tall",
      "--detail",
      "standard",
      "--run",
      "run-test-1",
      "--yes",
      fingerprint,
    ],
    keyMessage,
    studio: "fake-note-studio",
    madeBy: "fake",
    gets: "the whole note and its name",
    privateDetails: { looked: false, found: [] },
    cost: null,
    copies: [
      { what: "the note", deleteAt: "https://studio.example/notes" },
      { what: "the picture", deleteAt: "https://studio.example/pictures" },
    ],
    answers: { followed: ["shape", "detail"], onlyAsked: [] },
    source: {
      name: "tides.md",
      sha256: sha256Of(new TextEncoder().encode(noteText)),
    },
    settings: {
      shape: "tall",
      detail: "standard",
      style: null,
      focus: null,
    },
    outline: null,
  });
  expect(asked).toEqual([
    {
      shape: "tall",
      detail: "standard",
      style: null,
      source: { name: "tides.md", text: noteText },
      keyMessage,
      focus: null,
    },
  ]);
  expect(existsSync(stateRoot)).toBe(false);
});

test("the Plan passes on each Setting it was given and tells rules from requests", async () => {
  const { plan, asked } = noteStudio();
  const planned = await plan(
    ...pass,
    "--shape",
    "wide",
    "--detail",
    "concise",
    "--style",
    "bold",
    "--focus",
    "where crabs hide",
  );
  expect(planned.message).toContain(
    'fake-note-studio always follows: shape, detail, style. Only requests, which it may not follow: focus. Source: tides.md. Settings: wide, concise detail, style bold, focus "where crabs hide".',
  );
  expect(asked[0]).toMatchObject({
    shape: "wide",
    detail: "concise",
    style: "bold",
    focus: "where crabs hide",
  });
});

test("the Plan for a Studio that draws from an Outline shows its cost, and the Studio receives no note, note name or line number", async () => {
  const { plan, asked } = outlineStudio();
  const planned = await plan();
  expect(planned.message).toBe(
    'Key message: "Low tide is the best time to look for crabs." Plan: fake-outline-studio gets the Outline and never the note. It is a pretend Studio and draws no real picture. Nobody has looked for names or contact details in what would be sent. Estimated cost: 7 US cents. Spending: No monthly spending cap is set, so no picture can be drawn. Run spending cap plan --usd <amount> to set a cap first. No copy stays with fake-outline-studio. fake-outline-studio always follows: shape. Only requests, which it may not follow: detail, layout. Takeaways: 1. "Look under rocks", with a picture of "a crab under a rock"; your note says "Crabs hide under rocks." (line 4). 2. "Go at low tide", with a picture of "a beach with rock pools"; no line of the note is named for it. The words of your note are shown here only and are not sent. Layout: "one column, top to bottom". Source: tides.md. Settings: tall, standard detail, no style picked, no focus. Nothing was sent, and nothing is until you say yes with infographic make.',
  );
  expect(planned.data).toMatchObject({
    cost: { usCents: 7 },
    outline: {
      ...madeUpOutline,
      takeaways: [
        madeUpOutline.takeaways[0],
        { ...madeUpOutline.takeaways[1], lines: [] },
      ],
    },
  });
  expect(asked).toEqual([
    {
      shape: "tall",
      detail: "standard",
      style: null,
      keyMessage,
      takeaways: [
        { words: "Look under rocks", picture: "a crab under a rock" },
        { words: "Go at low tide", picture: "a beach with rock pools" },
      ],
      layout: "one column, top to bottom",
    },
  ]);
});

test("the Plan lists the names the agent found, or says it found none, and either way that it can miss some", async () => {
  const { plan, asked } = noteStudio();
  const listed = await plan(
    ...pass,
    "--private-detail",
    "Robin Example",
    "--private-detail",
    "robin@example.com",
  );
  expect(listed.message).toContain(
    'Names or contact details your agent found: "Robin Example", "robin@example.com". It can miss some.',
  );
  const none = await plan(...pass, "--no-private-details");
  expect(none.message).toContain(
    "Your agent looked for names and contact details and found none. It can miss some.",
  );
  expect(none.data).toMatchObject({
    privateDetails: { looked: true, found: [] },
  });
  expect(JSON.stringify(asked)).not.toContain("Robin");
});

const crossedFlags = [
  ["--key-message and --outline", [...pass, "--outline", "outline.json"]],
  [
    "--private-detail and --no-private-details",
    [...pass, "--private-detail", "Robin", "--no-private-details"],
  ],
  ["a shape that does not exist", [...pass, "--shape", "round"]],
  ["a detail that does not exist", [...pass, "--detail", "all"]],
] as const;

test.each(crossedFlags)("the Plan refuses %s", async (_label, flags) => {
  const { plan, asked } = noteStudio();
  const refused = await plan(...flags);
  expect(refused.outcome).toBe("refused");
  expect(asked).toEqual([]);
});

const noteRefusals = [
  [
    "no key message",
    [],
    "DOMAIN_KEY_MESSAGE_MISSING",
    "There is no key message for tides.md. Pass --key-message with the one sentence the infographic must get across, on one line.",
  ],
  [
    "a blank key message",
    ["--key-message", "  "],
    "DOMAIN_KEY_MESSAGE_MISSING",
    "There is no key message for tides.md. Pass --key-message with the one sentence the infographic must get across, on one line.",
  ],
  [
    "an Outline",
    ["--outline", "outline.json"],
    "DOMAIN_INFOGRAPHIC_REFUSED",
    "fake-note-studio reads the note itself and takes no Outline. Leave out --outline and pass --key-message.",
  ],
  [
    "a style it does not have",
    [...pass, "--style", "neon"],
    "DOMAIN_INFOGRAPHIC_REFUSED",
    'fake-note-studio has no style "neon". Pass one of sketch, bold, or leave out --style.',
  ],
  [
    "a blank focus",
    [...pass, "--focus", " "],
    "DOMAIN_INFOGRAPHIC_REFUSED",
    "--focus is not one line of 1 to 300 characters. Shorten it, or leave it out.",
  ],
] as const;

test.each(noteRefusals)(
  "a Studio that reads the note refuses %s and is asked nothing",
  async (_label, flags, causeCode, message) => {
    const { plan, asked } = noteStudio();
    expect(await plan(...flags)).toMatchObject({
      causeCode,
      message,
      data: null,
    });
    expect(asked).toEqual([]);
  },
);

test("a request the Adapter cannot honour is refused with its own cause and repair", async () => {
  const note = noteStudio();
  writeFileSync(
    join(note.home, "tides.md"),
    "x".repeat(noteCharacterLimit + 1),
  );
  expect(await note.plan(...pass)).toMatchObject({
    causeCode: "DOMAIN_INFOGRAPHIC_REFUSED",
    message:
      "fake-note-studio takes a note of at most 2000 characters. Shorten the note.",
  });
  expect(
    await outlineStudio().plan("--shape", "wide", "--detail", "detailed"),
  ).toMatchObject({
    causeCode: "DOMAIN_INFOGRAPHIC_REFUSED",
    message:
      "fake-outline-studio has no wide picture with detailed text. Pass --detail standard or --shape tall.",
  });
});

test("a missing note is refused as an unreadable Source", async () => {
  const { run } = noteStudio();
  expect(
    await run(["infographic", "make", "plan", "--source", "gone.md", ...pass]),
  ).toMatchObject({
    causeCode: "DOMAIN_SOURCE_UNREADABLE",
    message:
      "No Source file at gone.md. Pass --source with the path of an existing Markdown file.",
  });
});

test("a Studio that draws from an Outline refuses a missing Outline, a focus and any style, and is asked nothing", async () => {
  const { plan, planBare, asked } = outlineStudio();
  expect(await planBare(...pass)).toMatchObject({
    causeCode: "DOMAIN_INFOGRAPHIC_REFUSED",
    message:
      "fake-outline-studio draws from an Outline and never receives the note. Write an Outline of tides.md and pass it with --outline; its key message replaces --key-message.",
  });
  expect(await plan("--focus", "crabs")).toMatchObject({
    causeCode: "DOMAIN_INFOGRAPHIC_REFUSED",
    message:
      "fake-outline-studio draws from an Outline and takes no --focus. Leave it out, and put what matters most in the Outline.",
  });
  expect(await plan("--style", "bold")).toMatchObject({
    causeCode: "DOMAIN_INFOGRAPHIC_REFUSED",
    message:
      "fake-outline-studio has no styles to choose from. Leave out --style.",
  });
  expect(asked).toEqual([]);
});
