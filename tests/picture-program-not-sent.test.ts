import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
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
  test("D1: each cause gives its own plain message and repair, and an earlier attempt's unsent.json is not believed", async () => {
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

      const staleReq = pictureRequestFor("run-d1-stale");
      const staleFolder = join(h.picturesFolder, staleReq.run.text);
      const staleBytes = jsonRecordBytes(
        requestRecordJson(requestRecordFrom(staleReq)),
      );
      const staleStudio = new PictureProgramStudio({
        picturesFolder: h.picturesFolder,
        credentials: {
          lease: (credential) =>
            Promise.resolve({ kind: "missing", credential }),
          runProgram: () => {
            writeRunBytes(
              staleFolder,
              "unsent.json",
              jsonRecordBytes(
                notSentRecordJson({
                  version: 1,
                  run: staleReq.run,
                  requestSha256: sha256Of(staleBytes),
                  goodUntilMilliseconds: baseNowMilliseconds + 1,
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
      const staleAns = await staleStudio.draw(
        staleReq,
        yesForRequest(staleReq),
        never,
      );
      expect(staleAns.kind).toBe("refused");
      if (staleAns.kind === "refused") {
        expect(staleAns.cause).not.toContain("API key");
        expect(staleAns.cause).toContain("stopped before sending");
      }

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
