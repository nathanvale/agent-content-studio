import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { resultFromAnswer } from "../src/image-studio/answer-rules.ts";
import { runPictureProgramEntry } from "../src/image-studio/picture-program.ts";
import { createPictureBytes } from "./support/picture-bytes.ts";
import {
  baseNowMilliseconds,
  madeUpKey,
  never,
  pictureProgramSetup,
  pictureRequestFor,
  yesForRequest,
} from "./support/picture-program-setup.ts";

describe("a refusal before sending leaves the Run able to be asked again", () => {
  test.each(["made-up\nkey", "made-up-key-0001\n", "made up key", ""])(
    "a key that cannot be sent, %j, sends nothing and marks nothing as sent",
    async (badKey) => {
      const h = pictureProgramSetup();
      try {
        const request = pictureRequestFor("run-bad-key-1");
        const yes = yesForRequest(request);
        h.useKey(badKey);
        expect((await h.studio.draw(request, yes, never)).kind).toBe("refused");
        expect(
          existsSync(join(h.picturesFolder, request.run.text, "sent")),
        ).toBe(false);
        expect(h.requests()).toBe(0);
        h.useKey(madeUpKey);
        expect(await h.studio.draw(request, yes, never)).toMatchObject({
          kind: "failed",
          causeCode: "server-error",
        });
        expect(h.requests()).toBe(1);
      } finally {
        h.cleanup();
      }
    },
  );

  test("a Run folder that cannot be written is refused with a repair, not thrown", async () => {
    const h = pictureProgramSetup();
    const request = pictureRequestFor("run-no-write-1");
    const runFolder = join(h.picturesFolder, request.run.text);
    mkdirSync(runFolder, { mode: 0o700 });
    chmodSync(runFolder, 0o500);
    try {
      const answer = await h.studio.draw(
        request,
        yesForRequest(request),
        never,
      );
      expect(answer.kind).toBe("refused");
      if (answer.kind === "refused") expect(answer.repair).toContain(runFolder);
      expect(h.requests()).toBe(0);
    } finally {
      chmodSync(runFolder, 0o700);
      h.cleanup();
    }
  });
});

test("a program that cannot write its result says so without naming a path or the key, and the Run stays in doubt", async () => {
  const h = pictureProgramSetup();
  const request = pictureRequestFor("run-no-result-1");
  const runFolder = join(h.picturesFolder, request.run.text);
  try {
    let stagedNext: Buffer | undefined;
    h.useKey("");
    h.changeBeforeProgram(() => {
      stagedNext = readFileSync(join(h.picturesFolder, "next.json"));
    });
    await h.studio.draw(request, yesForRequest(request), never);
    if (stagedNext === undefined) throw new Error("Expected staged next.json");
    writeFileSync(join(h.picturesFolder, "next.json"), stagedNext, {
      mode: 0o600,
    });
    const failure = await runPictureProgramEntry(
      () => {
        chmodSync(runFolder, 0o500);
        return Promise.resolve(new Response("{}", { status: 500 }));
      },
      h.picturesFolder,
      { OPENAI_API_KEY: madeUpKey },
      () => baseNowMilliseconds,
    ).then(
      () => "no failure",
      (error: unknown) => String(error),
    );
    chmodSync(runFolder, 0o700);
    expect(failure).toBe(
      "Error: The picture program stopped before it could save its result (Error)",
    );
    expect(await h.studio.look(request.run)).toMatchObject({
      kind: "in-doubt",
      causeCode: "no-result",
      paid: "unknown",
    });
  } finally {
    chmodSync(runFolder, 0o700);
    h.cleanup();
  }
});

test("a model name that is not a plain name is not kept, so an answer cannot store words of its own", () => {
  const picture = createPictureBytes({
    width: 4,
    height: 4,
    colorType: 6,
    bitDepth: 8,
    interlace: 0,
  });
  const modelIn = (model: string) =>
    resultFromAnswer({
      status: 200,
      requestIdHeader: null,
      truncated: false,
      bodyBytes: new TextEncoder().encode(
        JSON.stringify({
          model,
          data: [{ b64_json: Buffer.from(picture).toString("base64") }],
        }),
      ),
    }).model;
  expect(modelIn("gpt-image-2.6-sunburst")).toBe("gpt-image-2.6-sunburst");
  expect(modelIn("A crab holds an umbrella")).toBeNull();
  expect(modelIn("a".repeat(65))).toBeNull();
});
