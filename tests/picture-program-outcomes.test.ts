import { expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256Of } from "../src/keep/rules.ts";
import { PictureProgramStudio } from "../src/image-studio/image-studio.ts";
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

const picture = createPictureBytes({
  width: 4,
  height: 4,
  colorType: 6,
  bitDepth: 8,
  interlace: 0,
});

const goodAnswer = {
  model: "gpt-image-2.6-sunburst",
  data: [{ b64_json: Buffer.from(picture).toString("base64") }],
  usage: {
    input_tokens: 300,
    input_tokens_details: { text_tokens: 100, image_tokens: 200 },
    output_tokens: 1000,
    total_tokens: 1300,
  },
};

const blockedAnswer = {
  error: {
    code: "moderation_blocked",
    message: "made-up words that must never be kept",
    moderation_details: {
      moderation_stage: "input",
      categories: ["violence", "Not A Category", 7],
    },
  },
};

const failures = [
  [200, {}, "picture-unusable", "unknown"],
  [400, { error: { code: "invalid_value" } }, "request-refused", "no"],
  [401, {}, "key-refused", "no"],
  [404, {}, "request-refused", "no"],
  [429, { error: { code: "rate_limit_exceeded" } }, "rate-limited", "no"],
  [429, { error: { type: "insufficient_quota" } }, "spending-limit", "no"],
  [503, {}, "server-error", "unknown"],
  [302, {}, "answer-unknown", "unknown"],
] as const;

test.each(failures)(
  "an answer of %i %j is %s, paid %s, and is asked for once",
  async (status, body, causeCode, paid) => {
    const h = pictureProgramSetup();
    try {
      const request = pictureRequestFor("run-failure-01");
      const yes = yesForRequest(request);
      h.answerWith(() => new Response(JSON.stringify(body), { status }));
      const first = await h.studio.draw(request, yes, never);
      expect(first).toMatchObject({ kind: "failed", causeCode, paid });
      expect(await h.studio.draw(request, yes, never)).toEqual(first);
      expect(h.requests()).toBe(1);
    } finally {
      h.cleanup();
    }
  },
);

test("a picture with a reference is drawn, priced from its usage, and looks the same later", async () => {
  const h = pictureProgramSetup();
  try {
    const request = {
      ...pictureRequestFor("run-drawn-001"),
      references: [
        { role: "style", sha256: sha256Of(picture), bytes: picture },
      ],
    } as const;
    h.answerWith(() => Response.json(goodAnswer));
    const drawn = await h.studio.draw(request, yesForRequest(request), never);
    expect(drawn).toMatchObject({
      kind: "done",
      form: "drawn",
      usage: { usCents: 3.3, costFrom: "usage" },
    });
    expect(drawn).toEqual(await h.studio.look(request.run));
    expect(h.requests()).toBe(1);
  } finally {
    h.cleanup();
  }
});

test("a blocked answer keeps its stage and plain categories, and none of its own words", async () => {
  const h = pictureProgramSetup();
  try {
    h.answerWith(() => Response.json(blockedAnswer, { status: 400 }));
    const blockedReq = pictureRequestFor("run-blocked-01");
    expect(
      await h.studio.draw(blockedReq, yesForRequest(blockedReq), never),
    ).toEqual({ kind: "blocked", stage: "input", categories: ["violence"] });
  } finally {
    h.cleanup();
  }
});

const untilAborted = (init: RequestInit) =>
  new Promise<Response>((_, reject) => {
    init.signal?.addEventListener("abort", () => reject(new Error("aborted")), {
      once: true,
    });
  });

test("a lost connection, a silent Studio and a stop after sending each leave the Run in doubt, never failed", async () => {
  const stop = new AbortController();
  const cases = [
    {
      causeCode: "connection-lost",
      signal: never,
      answer: () => Promise.reject(new Error("connection lost")),
    },
    { causeCode: "no-answer", signal: never, answer: untilAborted },
    {
      causeCode: "stopped",
      signal: stop.signal,
      answer: (init: RequestInit) => {
        const waiting = untilAborted(init);
        stop.abort();
        return waiting;
      },
    },
  ] as const;
  for (const { causeCode, signal, answer } of cases) {
    const h = pictureProgramSetup({
      programMilliseconds: 200,
      studioMilliseconds: 4000,
    });
    try {
      const request = pictureRequestFor("run-in-doubt-1");
      const yes = yesForRequest(request);
      h.answerWith(answer);
      const first = await h.studio.draw(request, yes, signal);
      expect(first).toMatchObject({
        kind: "in-doubt",
        causeCode,
        paid: "unknown",
      });
      expect(await h.studio.draw(request, yes, never)).toEqual(first);
      expect(h.requests()).toBe(1);
      expect(existsSync(join(h.picturesFolder, request.run.text, "sent"))).toBe(
        true,
      );
    } finally {
      h.cleanup();
    }
  }
});

test("a program that never ends is told to stop at the Studio's own limit, and the Run can be asked again", async () => {
  const h = pictureProgramSetup();
  try {
    const studio = new PictureProgramStudio({
      picturesFolder: h.picturesFolder,
      credentials: {
        lease: (credential) => Promise.resolve({ kind: "missing", credential }),
        runProgram: ({ signal }) =>
          new Promise((resolve) => {
            signal.addEventListener("abort", () =>
              resolve({ kind: "stopped", by: "signal" }),
            );
          }),
      },
      program: "picture-program",
      credential: "openai-api-key",
      limits: { programMilliseconds: 50, studioMilliseconds: 100 },
    });
    const request = pictureRequestFor("run-never-ends");
    expect(
      (await studio.draw(request, yesForRequest(request), never)).kind,
    ).toBe("refused");
    expect((await studio.look(request.run)).kind).toBe("not-sent");
  } finally {
    h.cleanup();
  }
});

test("a termination signal after sending ends the request and leaves the Run in doubt", async () => {
  const h = pictureProgramSetup();
  try {
    const request = pictureRequestFor("run-signal-001");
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
    const listenersBefore = process.listeners("SIGTERM");
    const code = await runPictureProgramEntry(
      (_url, init) => {
        const waiting = untilAborted(init);
        const added = process
          .listeners("SIGTERM")
          .filter((listener) => !listenersBefore.includes(listener));
        expect(added).toHaveLength(1);
        for (const listener of added) listener("SIGTERM");
        return waiting;
      },
      h.picturesFolder,
      { OPENAI_API_KEY: madeUpKey },
      () => baseNowMilliseconds,
    );
    expect(code).toBe(0);
    expect(await h.studio.look(request.run)).toMatchObject({
      kind: "in-doubt",
      causeCode: "stopped",
    });
    expect(process.listeners("SIGTERM")).toEqual(listenersBefore);
  } finally {
    h.cleanup();
  }
});
