import { expect, test } from "bun:test";
import { RunKey } from "../src/artifact/rules.ts";
import { OpenAiInfographicStudio } from "../src/image-studio/infographic-studio.ts";
import type { DrawImageLook } from "../src/image-studio/run-look.ts";
import type { OutlineRequest } from "../src/infographic/rules.ts";
import { sha256Of } from "../src/keep/rules.ts";
import type { ImageYes, InfographicLook } from "../src/shared/ports.ts";
import { samplePng } from "./support/meme.ts";
import {
  never,
  pictureProgramSetup,
  pictureRequestFor,
  yesForRequest,
} from "./support/picture-program-setup.ts";

const request: OutlineRequest = {
  shape: "wide",
  detail: "concise",
  style: null,
  keyMessage: "Look for crabs at low tide.",
  takeaways: [{ words: "Look under rocks", picture: "a crab" }],
  layout: "one row",
};
const parsed = RunKey.parse("low-tide");
if (!parsed.ok) throw new Error(parsed.cause);
const run = parsed.value;

function yesOf(shown: unknown): ImageYes {
  const planText = JSON.stringify(shown);
  return { planText, sha256: sha256Of(new TextEncoder().encode(planText)) };
}

function opened() {
  const setup = pictureProgramSetup();
  setup.answerWith(() =>
    Response.json({
      data: [{ b64_json: Buffer.from(samplePng(3)).toString("base64") }],
    }),
  );
  const studio = new OpenAiInfographicStudio(setup.studio);
  const planned = studio.plan(request);
  if (planned.kind !== "planned" || planned.sends === undefined)
    throw new Error("The made-up Outline was refused.");
  const { sends } = planned;
  const shown = { run: run.text, studio: "openai", sends };
  return { ...setup, images: setup.studio, studio, sends, shown };
}

test("only the code for this Run, Studio and exact request sends it", async () => {
  const { studio, sends, shown, requests } = opened();
  const wrong = [
    { ...shown, run: "high-tide" },
    { ...shown, studio: "another" },
    { ...shown, sends: { ...sends, caption: "Another key message." } },
    { ...shown, sends: { ...sends, prompt: `${sends.prompt} ` } },
    { ...shown, sends: { ...sends, size: "1024x1536" } },
    { ...shown, sends: { ...sends, quality: "high" } },
    {
      ...shown,
      sends: {
        ...sends,
        references: [{ role: "style", sha256: "a".repeat(64) }],
      },
    },
    { ...shown, sends: undefined },
    { run: run.text, studio: "openai", ...sends },
    { ...shown, imageStudio: { kind: "studio", studio: "openai" } },
  ].map(yesOf);
  for (const yes of [...wrong, { ...yesOf(shown), sha256: "a".repeat(64) }])
    expect(await studio.draw(run, request, yes, never)).toEqual({
      kind: "not-taken",
      cause: "The yes does not match this image request.",
      repair:
        "Run infographic make plan again and use the command it gives. If that is refused the same way, build and install the picture program again.",
    });
  expect(requests()).toBe(0);
  expect((await studio.draw(run, request, yesOf(shown), never)).kind).toBe(
    "done",
  );
  expect(requests()).toBe(1);
});

test("a wide picture is asked for as wide, with little detail", () => {
  const { sends } = opened();
  expect(sends.size).toBe("1536x1024");
  expect(sends.prompt).toContain("Keep every picture simple");
});

test("a command stopped before sending says the request was not taken", async () => {
  const { studio, shown, requests } = opened();
  expect(
    await studio.draw(run, request, yesOf(shown), AbortSignal.abort()),
  ).toMatchObject({ kind: "not-taken" });
  expect(requests()).toBe(0);
});

test("a Run already used for another picture is in doubt, never free to send", async () => {
  const { studio, images, shown, requests } = opened();
  const other = pictureRequestFor(run.text);
  await images.draw(other, yesForRequest(other), never);
  expect(await studio.draw(run, request, yesOf(shown), never)).toMatchObject({
    kind: "in-doubt",
    causeCode: "refused-after-sending",
  });
  expect(requests()).toBe(1);
});

const broken = {
  causeCode: "server-error",
  message: "It broke.",
  paid: "unknown",
} as const;
const looks: readonly (readonly [DrawImageLook, InfographicLook])[] = [
  [
    { kind: "blocked", stage: "output", categories: ["violence"] },
    {
      kind: "blocked",
      cause: "Its safety check stopped the picture (output, violence)",
    },
  ],
  [
    { kind: "blocked", stage: null, categories: [] },
    {
      kind: "blocked",
      cause: "Its safety check stopped the picture (no stage given)",
    },
  ],
  [
    { kind: "failed", ...broken, sent: true, usage: null },
    { kind: "failed", ...broken, sent: true, usage: null },
  ],
  [
    { kind: "failed", ...broken, sent: "unknown", usage: null },
    { kind: "in-doubt", ...broken, sent: "unknown" },
  ],
  [{ kind: "drawing" }, { kind: "drawing" }],
];

test.each(looks)("the image Studio's %o is told as %o", async (look, told) => {
  const { studio } = pictureProgramSetup();
  const infographics = new OpenAiInfographicStudio({
    capabilities: studio.capabilities,
    look: () => Promise.resolve(look),
    draw: () => Promise.resolve(look),
  });
  expect(await infographics.look(run)).toEqual(told);
});
