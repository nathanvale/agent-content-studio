import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { RunKey } from "../src/artifact/rules.ts";
import { planSha256Of, planTextOf } from "../src/concept/rules.ts";
import { resultFromAnswer } from "../src/image-studio/answer-rules.ts";
import { PictureProgramStudio } from "../src/image-studio/image-studio.ts";
import { runPictureProgram } from "../src/image-studio/picture-program.ts";
import { resultRecordJson } from "../src/image-studio/result-rules.ts";
import {
  checkStudioLimits,
  nextGoodForLimit,
  parseNextRecord,
  requestRecordFrom,
  requestRecordJson,
  type ResultOutcome,
  type ResultRecord,
} from "../src/image-studio/rules.ts";
import {
  createSentBytes,
  jsonRecordBytes,
  writeRunBytes,
} from "../src/image-studio/run-folder.ts";
import { parseNotSentRecord } from "../src/image-studio/not-sent-rules.ts";
import { sha256Of } from "../src/keep/rules.ts";
import { parsePictureBytes } from "../src/shared/picture-bytes.ts";
import type { CredentialsPort } from "../src/shared/ports.ts";
import {
  createPictureBytes,
  pictureChunk,
  pictureSignature,
} from "./support/picture-bytes.ts";
import {
  baseNowMilliseconds,
  madeUpKey,
  never,
  pictureProgramSetup,
  pictureRequestFor,
  yesForRequest,
} from "./support/picture-program-setup.ts";
import { testFolder } from "./support/test-folder.ts";

const samplePng = createPictureBytes({
  width: 4,
  height: 4,
  colorType: 6,
  bitDepth: 8,
  interlace: 0,
});

const okPictureResponse = () =>
  Response.json({
    model: "gpt-image-2.6-sunburst",
    data: [{ b64_json: Buffer.from(samplePng).toString("base64") }],
  });

function makeRunKey(label: string): RunKey {
  const parsed = RunKey.parse(label);
  if (!parsed.ok) throw new Error(parsed.cause);
  return parsed.value;
}

function writeStagedResult(
  runFolder: string,
  run: RunKey,
  resultRequestSha256: string,
  outcome: ResultOutcome,
): void {
  const record: ResultRecord = {
    version: 1,
    run,
    requestSha256: resultRequestSha256,
    bodySha256: "a".repeat(64),
    promptSha256: "b".repeat(64),
    captionSha256: "c".repeat(64),
    referenceSha256s: [],
    openAiRequestId: "req_test_001",
    model: "gpt-image-2.6-sunburst",
    outcome,
  };
  createSentBytes(runFolder);
  writeRunBytes(
    runFolder,
    "result.json",
    jsonRecordBytes(resultRecordJson(record)),
  );
}

describe("A: every result belongs to its own request", () => {
  const nonDoneOutcomes: readonly [string, ResultOutcome][] = [
    ["blocked", { kind: "blocked", stage: "input", categories: ["violence"] }],
    [
      "failed",
      {
        kind: "failed",
        causeCode: "server-error",
        message: "Server error",
        paid: "no",
        costUsCents: null,
      },
    ],
    [
      "in-doubt",
      {
        kind: "in-doubt",
        causeCode: "no-answer",
        message: "No answer",
        paid: "unknown",
      },
    ],
  ];

  test.each(nonDoneOutcomes)(
    "A1: a %s result whose requestSha256 does not match request.json is refused as in-doubt result-unusable",
    async (_label, outcome) => {
      const root = testFolder("pic-a1-");
      const picturesFolder = join(root, "pictures");
      mkdirSync(picturesFolder, { mode: 0o700, recursive: true });
      const request = pictureRequestFor("run-a1-check");
      const runFolder = join(picturesFolder, request.run.text);
      mkdirSync(runFolder, { mode: 0o700, recursive: true });
      const requestBytes = jsonRecordBytes(
        requestRecordJson(requestRecordFrom(request)),
      );
      writeRunBytes(runFolder, "request.json", requestBytes);
      writeStagedResult(runFolder, request.run, "f".repeat(64), outcome);
      const credentials: CredentialsPort = {
        lease: (credential) => Promise.resolve({ kind: "missing", credential }),
        runProgram: () => Promise.resolve({ kind: "ended" }),
      };
      const studio = new PictureProgramStudio({
        picturesFolder,
        credentials,
        program: "picture-program",
        credential: "openai-api-key",
      });
      try {
        expect(await studio.look(request.run)).toMatchObject({
          kind: "in-doubt",
          causeCode: "result-unusable",
          sent: true,
          paid: "unknown",
        });
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );

  test("A2: draw refuses to believe a result written for a different request after the program ends", async () => {
    const root = testFolder("pic-a2-");
    const picturesFolder = join(root, "pictures");
    mkdirSync(picturesFolder, { mode: 0o700, recursive: true });
    const request = pictureRequestFor("run-a2-check");
    const otherRequest = { ...request, caption: "Different caption" };
    const otherBytes = jsonRecordBytes(
      requestRecordJson(requestRecordFrom(otherRequest)),
    );
    const otherSha = sha256Of(otherBytes);
    const runFolder = join(picturesFolder, request.run.text);
    const credentials: CredentialsPort = {
      lease: (credential) => Promise.resolve({ kind: "missing", credential }),
      runProgram: () => {
        writeRunBytes(runFolder, "request.json", otherBytes);
        writeStagedResult(runFolder, request.run, otherSha, {
          kind: "failed",
          causeCode: "server-error",
          message: "Other request failed",
          paid: "no",
          costUsCents: null,
        });
        return Promise.resolve({ kind: "ended" });
      },
    };
    const studio = new PictureProgramStudio({
      picturesFolder,
      credentials,
      program: "picture-program",
      credential: "openai-api-key",
    });
    try {
      const answer = await studio.draw(request, yesForRequest(request), never);
      expect(answer).toMatchObject({
        kind: "in-doubt",
        causeCode: "result-unusable",
        sent: true,
        paid: "unknown",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("B: an old or future next.json starts nothing", () => {
  test("B1: a file at its goodUntilMilliseconds sends nothing; 1 ms before is sent", async () => {
    const h = pictureProgramSetup({
      programMilliseconds: 1000,
      studioMilliseconds: 5000,
    });
    h.answerWith(okPictureResponse);
    try {
      const goodUntil = baseNowMilliseconds + 5000;
      const reqAt = pictureRequestFor("run-b1-at");
      h.useStudioNow(() => baseNowMilliseconds);
      h.useProgramNow(() => goodUntil);
      const atLimit = await h.studio.draw(reqAt, yesForRequest(reqAt), never);
      expect(atLimit).toMatchObject({ kind: "refused" });
      if (atLimit.kind === "refused") expect(atLimit.cause).toContain("old");
      expect(h.requests()).toBe(0);

      const reqBefore = pictureRequestFor("run-b1-before");
      h.useProgramNow(() => goodUntil - 1);
      const beforeLimit = await h.studio.draw(
        reqBefore,
        yesForRequest(reqBefore),
        never,
      );
      expect(beforeLimit.kind).toBe("done");
      expect(h.requests()).toBe(1);
    } finally {
      h.cleanup();
    }
  });

  test("B2: a file >600,000 ms ahead sends nothing; exactly 600,000 ms ahead is sent; Adapter caps goodUntilMilliseconds at 600,000 ms", async () => {
    const h = pictureProgramSetup({
      programMilliseconds: 1000,
      studioMilliseconds: 900_000,
    });
    h.answerWith(okPictureResponse);
    try {
      const reqCap = pictureRequestFor("run-b2-cap");
      let stagedNextText = "";
      h.useStudioNow(() => baseNowMilliseconds);
      h.useProgramNow(() => baseNowMilliseconds);
      h.changeBeforeProgram(() => {
        stagedNextText = readFileSync(
          join(h.picturesFolder, "next.json"),
          "utf8",
        );
      });
      const capped = await h.studio.draw(reqCap, yesForRequest(reqCap), never);
      expect(capped.kind).toBe("done");
      const nextParsed = parseNextRecord(JSON.parse(stagedNextText));
      expect(nextParsed?.goodUntilMilliseconds).toBe(
        baseNowMilliseconds + nextGoodForLimit,
      );
      h.changeBeforeProgram(() => {});

      const reqAhead = pictureRequestFor("run-b2-ahead");
      h.useProgramNow(() => baseNowMilliseconds - 1);
      const tooAhead = await h.studio.draw(
        reqAhead,
        yesForRequest(reqAhead),
        never,
      );
      expect(tooAhead).toMatchObject({
        kind: "refused",
        cause:
          "The staged request is too old to send, or this computer's clock was changed.",
      });
      expect(h.requests()).toBe(1);
    } finally {
      h.cleanup();
    }
  });

  test("B3: window is checked again just before creating sent (clock moves during picture cleaning)", async () => {
    const h = pictureProgramSetup({
      programMilliseconds: 1000,
      studioMilliseconds: 5000,
    });
    h.answerWith(okPictureResponse);
    try {
      const request = {
        ...pictureRequestFor("run-b3-second-check"),
        references: [
          {
            role: "style" as const,
            sha256: sha256Of(samplePng),
            bytes: samplePng,
          },
        ],
      };
      let calls = 0;
      h.useStudioNow(() => baseNowMilliseconds);
      h.useProgramNow(() => {
        calls += 1;
        return calls === 1 ? baseNowMilliseconds : baseNowMilliseconds + 5000;
      });
      const answer = await h.studio.draw(
        request,
        yesForRequest(request),
        never,
      );
      expect(answer.kind).toBe("refused");
      expect(calls).toBe(2);
      expect(h.requests()).toBe(0);
      expect(existsSync(join(h.picturesFolder, request.run.text, "sent"))).toBe(
        false,
      );
      const unsent = parseNotSentRecord(
        JSON.parse(
          readFileSync(
            join(h.picturesFolder, request.run.text, "unsent.json"),
            "utf8",
          ),
        ),
      );
      expect(unsent?.causeCode).toBe("too-old");
    } finally {
      h.cleanup();
    }
  });

  test("B4: a version 1 next.json sends nothing", async () => {
    const root = testFolder("pic-b4-");
    const picturesFolder = join(root, "pictures");
    const request = pictureRequestFor("run-b4-v1");
    const runFolder = join(picturesFolder, request.run.text);
    mkdirSync(runFolder, { mode: 0o700, recursive: true });
    const reqBytes = jsonRecordBytes(
      requestRecordJson(requestRecordFrom(request)),
    );
    const yes = yesForRequest(request);
    writeRunBytes(runFolder, "request.json", reqBytes);
    writeRunBytes(
      runFolder,
      "yes.json",
      new TextEncoder().encode(yes.planText),
    );
    writeRunBytes(
      picturesFolder,
      "next.json",
      jsonRecordBytes({
        version: 1,
        run: request.run.text,
        requestSha256: sha256Of(reqBytes),
        yesSha256: yes.sha256,
        deadlineMilliseconds: 1000,
        goodUntilMilliseconds: baseNowMilliseconds + 60_000,
      }),
    );
    let called = false;
    try {
      const code = await runPictureProgram({
        folder: picturesFolder,
        env: { OPENAI_API_KEY: madeUpKey },
        signal: never,
        now: () => baseNowMilliseconds,
        call: () => {
          called = true;
          return Promise.resolve(okPictureResponse());
        },
      });
      expect(code).toBe(3);
      expect(called).toBe(false);
      expect(existsSync(join(runFolder, "sent"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("C: planSha256Of and planTextOf pinned at BASE", () => {
  test("planSha256Of matches the digest computed at BASE and hashes planTextOf", () => {
    const req = {
      run: makeRunKey("run-pin-001"),
      caption: "Low tide, high hopes",
      prompt: "A crab holds an umbrella beside a wide beach.",
      size: "1024x1536" as const,
      quality: "medium" as const,
      references: [
        {
          role: "style" as const,
          sha256: "a".repeat(64),
          bytes: new Uint8Array([1, 2, 3]),
        },
      ],
    };
    const studio = { kind: "studio" as const, studio: "openai" };
    const details = {
      archetypes: [{ name: "meme-image", version: 1 }],
      packs: [{ reference: "ink@1" as const, sha256: "b".repeat(64) }],
      items: [
        {
          list: "characters" as const,
          key: "crab",
          looksLike: "a small red crab",
        },
      ],
    };
    const pinned =
      "8471a7b1cbd8c31e982eb6e9948aa79b4a3c379a9c84cc335536d5a483c095b1";
    expect(planSha256Of(req, studio, details)).toBe(pinned);
    expect(
      sha256Of(new TextEncoder().encode(planTextOf(req, studio, details))),
    ).toBe(pinned);
  });
});

describe("G1 and G2: pixel header check before unpacking and studio limits", () => {
  test("G1: a PNG with header over 4,000,000 pixels and corrupt body is refused before unpacking", () => {
    const ihdr = new Uint8Array(13);
    new DataView(ihdr.buffer).setUint32(0, 2001, false);
    new DataView(ihdr.buffer).setUint32(4, 2000, false);
    ihdr[8] = 8;
    ihdr[9] = 6;
    const overLimitCorruptBody = new Uint8Array(
      Buffer.concat([
        pictureSignature,
        pictureChunk("IHDR", ihdr),
        pictureChunk("IDAT", new Uint8Array([0xff, 0x00, 0xde, 0xad])),
        pictureChunk("IEND", new Uint8Array(0)),
      ]),
    );
    let unpackCalls = 0;
    const countingParser: typeof parsePictureBytes = (bytes) => {
      unpackCalls += 1;
      return parsePictureBytes(bytes);
    };
    const refused = resultFromAnswer({
      status: 200,
      requestIdHeader: null,
      truncated: false,
      bodyBytes: new TextEncoder().encode(
        JSON.stringify({
          model: "gpt-image-2.6-sunburst",
          data: [
            { b64_json: Buffer.from(overLimitCorruptBody).toString("base64") },
          ],
        }),
      ),
      parsePicture: countingParser,
    });
    expect(refused.outcome).toMatchObject({
      kind: "failed",
      causeCode: "picture-unusable",
    });
    expect(unpackCalls).toBe(0);

    const accepted = resultFromAnswer({
      status: 200,
      requestIdHeader: null,
      truncated: false,
      bodyBytes: new TextEncoder().encode(
        JSON.stringify({
          model: "gpt-image-2.6-sunburst",
          data: [{ b64_json: Buffer.from(samplePng).toString("base64") }],
        }),
      ),
      parsePicture: countingParser,
    });
    expect(accepted.outcome.kind).toBe("done");
    expect(unpackCalls).toBe(1);
  });

  test("G2: checkStudioLimits accepts exact bounds and refuses past them, naming both limits on every refusal", () => {
    expect(
      checkStudioLimits({
        programMilliseconds: 1,
        studioMilliseconds: 2,
      }),
    ).toEqual({ ok: true });
    expect(
      checkStudioLimits({
        programMilliseconds: 240_000,
        studioMilliseconds: 2_147_483_647,
      }),
    ).toEqual({ ok: true });

    const cases: readonly (readonly [number, number])[] = [
      [0, 500],
      [240_001, 300_000],
      [500, 500],
      [240_000, 2_147_483_648],
    ];
    for (const [programMilliseconds, studioMilliseconds] of cases) {
      const checked = checkStudioLimits({
        programMilliseconds,
        studioMilliseconds,
      });
      expect(checked.ok).toBe(false);
      if (!checked.ok) {
        expect(checked.cause).toContain(String(programMilliseconds));
        expect(checked.cause).toContain(String(studioMilliseconds));
      }
    }
  });
});
