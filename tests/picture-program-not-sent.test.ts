import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { ImageRequest } from "../src/concept/rules.ts";
import { PictureProgramStudio } from "../src/image-studio/image-studio.ts";
import { notSentRecordJson } from "../src/image-studio/not-sent-rules.ts";
import { runPictureProgram } from "../src/image-studio/picture-program.ts";
import {
  nextRecordJson,
  requestRecordFrom,
  requestRecordJson,
} from "../src/image-studio/rules.ts";
import {
  createSentBytes,
  jsonRecordBytes,
  writeRunBytes,
} from "../src/image-studio/run-folder.ts";
import { sha256Of } from "../src/keep/rules.ts";
import { createPictureBytes } from "./support/picture-bytes.ts";
import {
  baseNowMilliseconds,
  madeUpKey,
  never,
  pictureProgramSetup,
  pictureRequestFor,
  yesForRequest,
} from "./support/picture-program-setup.ts";
import { testFolder } from "./support/test-folder.ts";

const pngA = createPictureBytes({
  width: 4,
  height: 4,
  colorType: 6,
  bitDepth: 8,
  interlace: 0,
  seed: 11,
});

describe("D: unsent.json reports why nothing was sent, and sent always wins", () => {
  test("D1: each cause gives its own plain message and repair", async () => {
    const h = pictureProgramSetup();
    try {
      const keyReq = pictureRequestFor("run-d1-key");
      h.useKey("");
      const keyAns = await h.studio.draw(keyReq, yesForRequest(keyReq), never);
      expect(keyAns.kind).toBe("refused");
      if (keyAns.kind === "refused") {
        expect(keyAns.cause).toContain("API key");
        expect(keyAns.repair).toContain("Credentials");
      }

      h.useKey(madeUpKey);
      const refReq: ImageRequest = {
        ...pictureRequestFor("run-d1-ref"),
        references: [
          { role: "style", sha256: sha256Of(pngA), bytes: pngA },
          {
            role: "character",
            sha256: sha256Of(new TextEncoder().encode("not-a-png")),
            bytes: new TextEncoder().encode("not-a-png"),
          },
        ],
      };
      const refAns = await h.studio.draw(refReq, yesForRequest(refReq), never);
      expect(refAns.kind).toBe("refused");
      if (refAns.kind === "refused") {
        expect(refAns.cause).toContain("Reference picture 2");
        expect(refAns.repair).toContain("reference picture 2");
      }

      const reqBad = pictureRequestFor("run-d1-req");
      h.changeBeforeProgram(() => {
        writeFileSync(
          join(h.picturesFolder, reqBad.run.text, "request.json"),
          "{}",
        );
      });
      const reqAns = await h.studio.draw(reqBad, yesForRequest(reqBad), never);
      expect(reqAns.kind).toBe("refused");
      if (reqAns.kind === "refused")
        expect(reqAns.cause).toContain("request file");
    } finally {
      h.cleanup();
    }
  });

  const attempt = pictureRequestFor("run-d1-attempt");
  const attemptRecord: Parameters<typeof notSentRecordJson>[0] = {
    version: 1,
    run: attempt.run,
    requestSha256: sha256Of(
      jsonRecordBytes(requestRecordJson(requestRecordFrom(attempt))),
    ),
    goodUntilMilliseconds: baseNowMilliseconds + 360_000,
    causeCode: "stopped-before-sending",
    reference: null,
  };
  const generalCause = `The picture program stopped before sending Run ${attempt.run.text}.`;
  const records: readonly [string, typeof attemptRecord, string][] = [
    [
      "this attempt's reason is believed",
      attemptRecord,
      "The picture program was stopped before sending the request.",
    ],
    [
      "an earlier attempt's reason is not",
      { ...attemptRecord, goodUntilMilliseconds: baseNowMilliseconds + 1 },
      generalCause,
    ],
    [
      "another request's reason is not",
      { ...attemptRecord, requestSha256: "a".repeat(64) },
      generalCause,
    ],
    [
      "another Run's reason is not",
      { ...attemptRecord, run: pictureRequestFor("run-d1-other").run },
      generalCause,
    ],
  ];
  const attemptStudio = (
    picturesFolder: string,
    record: typeof attemptRecord,
    duringProgram: () => void = () => {},
  ) =>
    new PictureProgramStudio({
      picturesFolder,
      credentials: {
        lease: (credential) => Promise.resolve({ kind: "missing", credential }),
        runProgram: () => {
          writeRunBytes(
            join(picturesFolder, attempt.run.text),
            "unsent.json",
            jsonRecordBytes(notSentRecordJson(record)),
          );
          duringProgram();
          return Promise.resolve({ kind: "ended" });
        },
      },
      program: "picture-program",
      credential: "openai-api-key",
      now: () => baseNowMilliseconds,
    });

  test.each(records)("D1: %s", async (_label, record, cause) => {
    const h = pictureProgramSetup();
    try {
      const studio = attemptStudio(h.picturesFolder, record);
      expect(
        await studio.draw(attempt, yesForRequest(attempt), never),
      ).toMatchObject({ kind: "refused", cause });
    } finally {
      h.cleanup();
    }
  });

  test("D1: when the person stops the command, the answer is not sent, not a refusal", async () => {
    const h = pictureProgramSetup();
    const stop = new AbortController();
    try {
      const studio = attemptStudio(h.picturesFolder, attemptRecord, () =>
        stop.abort(),
      );
      expect(
        await studio.draw(attempt, yesForRequest(attempt), stop.signal),
      ).toEqual({ kind: "not-sent" });
    } finally {
      h.cleanup();
    }
  });

  test("D2: a sent mark that appears while the program refuses gets no unsent.json", async () => {
    const h = pictureProgramSetup();
    try {
      const request = pictureRequestFor("run-d2-race");
      const runFolder = join(h.picturesFolder, request.run.text);
      h.useProgramNow(() => {
        createSentBytes(runFolder);
        return baseNowMilliseconds + 900_000;
      });
      expect(
        await h.studio.draw(request, yesForRequest(request), never),
      ).toMatchObject({ kind: "in-doubt", causeCode: "no-result" });
      expect(existsSync(join(runFolder, "unsent.json"))).toBe(false);
      expect(h.requests()).toBe(0);
    } finally {
      h.cleanup();
    }
  });

  test("D1: a Run folder that cannot be written still stops cleanly", async () => {
    const h = pictureProgramSetup();
    try {
      const roReq = pictureRequestFor("run-d1-ro");
      const roFolder = join(h.picturesFolder, roReq.run.text);
      mkdirSync(roFolder, { mode: 0o700, recursive: true });
      const roBytes = jsonRecordBytes(
        requestRecordJson(requestRecordFrom(roReq)),
      );
      const roYes = yesForRequest(roReq);
      writeRunBytes(roFolder, "request.json", roBytes);
      writeRunBytes(
        roFolder,
        "yes.json",
        new TextEncoder().encode(roYes.planText),
      );
      writeRunBytes(
        h.picturesFolder,
        "next.json",
        jsonRecordBytes(
          nextRecordJson({
            version: 2,
            run: roReq.run,
            requestSha256: sha256Of(roBytes),
            yesSha256: roYes.sha256,
            deadlineMilliseconds: 1000,
            goodUntilMilliseconds: baseNowMilliseconds + 60_000,
          }),
        ),
      );
      chmodSync(roFolder, 0o500);
      try {
        const roCode = await runPictureProgram({
          folder: h.picturesFolder,
          env: { OPENAI_API_KEY: "" },
          signal: never,
          now: () => baseNowMilliseconds,
          call: () => Promise.reject(new Error("must not call")),
        });
        expect(roCode).toBe(3);
      } finally {
        chmodSync(roFolder, 0o700);
      }
    } finally {
      h.cleanup();
    }
  });

  test("D2: sent always beats unsent.json", async () => {
    const root = testFolder("pic-d2-");
    const picturesFolder = join(root, "pictures");
    mkdirSync(picturesFolder, { mode: 0o700, recursive: true });
    const request = pictureRequestFor("run-d2-sent-wins");
    const runFolder = join(picturesFolder, request.run.text);
    const reqBytes = jsonRecordBytes(
      requestRecordJson(requestRecordFrom(request)),
    );
    const studio = new PictureProgramStudio({
      picturesFolder,
      credentials: {
        lease: (credential) => Promise.resolve({ kind: "missing", credential }),
        runProgram: () => {
          createSentBytes(runFolder);
          writeRunBytes(
            runFolder,
            "unsent.json",
            jsonRecordBytes(
              notSentRecordJson({
                version: 1,
                run: request.run,
                requestSha256: sha256Of(reqBytes),
                goodUntilMilliseconds: baseNowMilliseconds + 360_000,
                causeCode: "key-unusable",
                reference: null,
              }),
            ),
          );
          return Promise.resolve({ kind: "ended" });
        },
      },
      program: "picture-program",
      credential: "openai-api-key",
      now: () => baseNowMilliseconds,
    });
    try {
      const answer = await studio.draw(request, yesForRequest(request), never);
      expect(answer).toMatchObject({
        kind: "in-doubt",
        causeCode: "no-result",
        sent: true,
        paid: "unknown",
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
