import { describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { RunKey } from "../src/artifact/rules.ts";
import type { ImageRequest } from "../src/concept/rules.ts";
import { PictureProgramStudio } from "../src/image-studio/image-studio.ts";
import { resultRecordJson } from "../src/image-studio/result-rules.ts";
import {
  nextRecordJson,
  requestRecordFrom,
  requestRecordJson,
  type ResultRecord,
} from "../src/image-studio/rules.ts";
import {
  createSentBytes,
  jsonRecordBytes,
  writeRunBytes,
} from "../src/image-studio/run-folder.ts";
import { sha256Of } from "../src/keep/rules.ts";
import { FakeCredentials } from "./support/fakes/credentials.ts";
import { createPictureBytes } from "./support/picture-bytes.ts";
import {
  minimalSystemPath,
  readRecordedRequests,
  waitForPath,
  writeNetworkPlan,
} from "./support/picture-program-plan.ts";
import { yesForRequest } from "./support/picture-program-setup.ts";
import { testFolder } from "./support/test-folder.ts";

const testEntryPath = resolve(
  import.meta.dir,
  "./support/picture-program-test-entry.ts",
);
const madeUpKey = "made-up-key-0001";
const never = new AbortController().signal;

const samplePng = createPictureBytes({
  width: 8,
  height: 8,
  colorType: 6,
  bitDepth: 8,
  interlace: 0,
});

function makeRunKey(label: string): RunKey {
  const parsed = RunKey.parse(label);
  if (!parsed.ok) throw new Error(parsed.cause);
  return parsed.value;
}

function makeRequest(runLabel: string, seed = 1): ImageRequest {
  const refBytes = createPictureBytes({
    width: 6,
    height: 6,
    colorType: 6,
    bitDepth: 8,
    interlace: 0,
    seed,
  });
  return {
    run: makeRunKey(runLabel),
    caption: `Caption ${String(seed)}`,
    prompt: `Prompt ${String(seed)}`,
    size: "1024x1024",
    quality: "medium",
    references: [
      { role: "style", sha256: sha256Of(refBytes), bytes: refBytes },
    ],
  };
}

function writeRunStage(
  picturesFolder: string,
  request: ImageRequest,
  stage: number,
): void {
  const runFolder = join(picturesFolder, request.run.text);
  mkdirSync(runFolder, { mode: 0o700, recursive: true });
  const reqBytes = jsonRecordBytes(
    requestRecordJson(requestRecordFrom(request)),
  );
  const reqSha = sha256Of(reqBytes);
  const refBytes = request.references[0]?.bytes ?? samplePng;
  const yes = yesForRequest(request);
  if (stage >= 1) writeRunBytes(runFolder, "given-1", refBytes);
  if (stage >= 2) {
    writeRunBytes(runFolder, "request.json", reqBytes);
    writeRunBytes(
      runFolder,
      "yes.json",
      new TextEncoder().encode(yes.planText),
    );
  }
  if (stage >= 3)
    writeRunBytes(
      picturesFolder,
      "next.json",
      jsonRecordBytes(
        nextRecordJson({
          version: 2,
          run: request.run,
          requestSha256: reqSha,
          yesSha256: yes.sha256,
          deadlineMilliseconds: 1000,
          goodUntilMilliseconds: Date.now() + 60_000,
        }),
      ),
    );
  if (stage >= 4) writeRunBytes(runFolder, "ref-1.png", samplePng);
  if (stage >= 5) createSentBytes(runFolder);
  if (stage >= 6) writeRunBytes(runFolder, "picture.png", samplePng);
  if (stage >= 7) {
    const rec: ResultRecord = {
      version: 1,
      run: request.run,
      requestSha256: reqSha,
      bodySha256: "a".repeat(64),
      promptSha256: "b".repeat(64),
      captionSha256: "c".repeat(64),
      referenceSha256s: [sha256Of(samplePng)],
      openAiRequestId: "req_stage_7",
      model: "gpt-image-2.6-sunburst",
      outcome: {
        kind: "done",
        pictureSha256: sha256Of(samplePng),
        costUsCents: 10,
        costFrom: "estimate",
        tokens: null,
      },
    };
    writeRunBytes(
      runFolder,
      "result.json",
      jsonRecordBytes(resultRecordJson(rec)),
    );
  }
}

describe("picture program lifecycle, concurrency and deadlines", () => {
  test("stopping after each written file N=1..7 matches the SPEC table and never sends twice after sent", async () => {
    const root = testFolder("pic-stop-n-");
    const picturesFolder = join(root, "pictures");
    const planFolder = join(root, "plan");
    const home = join(root, "home");
    mkdirSync(picturesFolder, { mode: 0o700, recursive: true });
    mkdirSync(home, { mode: 0o700, recursive: true });
    writeNetworkPlan(planFolder, {
      expectedKey: madeUpKey,
      steps: [
        {
          kind: "response",
          status: 200,
          bodyText: JSON.stringify({
            created: 1735286400,
            model: "gpt-image-2.6-sunburst",
            data: [{ b64_json: Buffer.from(samplePng).toString("base64") }],
          }),
        },
      ],
    });
    const credentials = new FakeCredentials(
      new Map([["openai-api-key", madeUpKey]]),
      {
        programs: new Map([
          [
            "picture-program",
            {
              command: [process.execPath, testEntryPath, planFolder],
              workingFolder: picturesFolder,
              home,
              envKey: "OPENAI_API_KEY",
              limitMilliseconds: 4500,
              graceMilliseconds: 300,
            },
          ],
        ]),
      },
    );
    const studio = new PictureProgramStudio({
      picturesFolder,
      credentials,
      program: "picture-program",
      credential: "openai-api-key",
      limits: { programMilliseconds: 4000, studioMilliseconds: 4800 },
    });

    try {
      for (let stage = 1; stage <= 7; stage += 1) {
        const request = makeRequest(`run-stage-00${String(stage)}`, stage);
        writeRunStage(picturesFolder, request, stage);
        const looked = await studio.look(request.run);
        const unfinishedKind = stage <= 4 ? "drawing" : "in-doubt";
        const expectedKind =
          stage <= 2 ? "not-sent" : stage <= 6 ? unfinishedKind : "done";
        expect(looked.kind).toBe(expectedKind);
        if (stage >= 5) {
          const beforeCount = readRecordedRequests(planFolder).length;
          expect(
            await studio.draw(request, yesForRequest(request), never),
          ).toEqual(looked);
          expect(readRecordedRequests(planFolder).length).toBe(beforeCount);
        }
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("two real programs started at the same moment for one Run send exactly one request", async () => {
    const root = testFolder("pic-race-");
    const picturesFolder = join(root, "pictures");
    const planFolder = join(root, "plan");
    const home = join(root, "home");
    mkdirSync(picturesFolder, { mode: 0o700, recursive: true });
    mkdirSync(home, { mode: 0o700, recursive: true });
    const run = makeRunKey("run-race-001");
    const runFolder = join(picturesFolder, run.text);
    mkdirSync(runFolder, { mode: 0o700, recursive: true });
    const raceRequest: ImageRequest = {
      run,
      caption: "Race caption",
      prompt: "Race prompt",
      size: "1024x1024",
      quality: "medium",
      references: [],
    };
    const raceYes = yesForRequest(raceRequest);
    const reqBytes = jsonRecordBytes(
      requestRecordJson(requestRecordFrom(raceRequest)),
    );
    writeRunBytes(runFolder, "request.json", reqBytes);
    writeRunBytes(
      runFolder,
      "yes.json",
      new TextEncoder().encode(raceYes.planText),
    );
    writeRunBytes(
      picturesFolder,
      "next.json",
      jsonRecordBytes(
        nextRecordJson({
          version: 2,
          run,
          requestSha256: sha256Of(reqBytes),
          yesSha256: raceYes.sha256,
          deadlineMilliseconds: 2000,
          goodUntilMilliseconds: Date.now() + 60_000,
        }),
      ),
    );
    writeNetworkPlan(planFolder, {
      expectedKey: madeUpKey,
      steps: [
        {
          kind: "response",
          status: 200,
          bodyText: JSON.stringify({
            created: 1735286400,
            model: "gpt-image-2.6-sunburst",
            data: [{ b64_json: Buffer.from(samplePng).toString("base64") }],
          }),
        },
        {
          kind: "response",
          status: 200,
          bodyText: JSON.stringify({
            created: 1735286400,
            model: "gpt-image-2.6-sunburst",
            data: [{ b64_json: Buffer.from(samplePng).toString("base64") }],
          }),
        },
      ],
    });
    const env = {
      HOME: home,
      LANG: "C",
      PATH: minimalSystemPath,
      OPENAI_API_KEY: madeUpKey,
    };
    try {
      const startChild = () =>
        new Promise<number | null>((resolveExit) => {
          const child = spawn(process.execPath, [testEntryPath, planFolder], {
            cwd: picturesFolder,
            env,
            stdio: "ignore",
          });
          child.once("exit", (code) => resolveExit(code));
        });
      const codes = await Promise.all([startChild(), startChild()]);
      expect(codes.toSorted()).toEqual([0, 3]);
      expect(readRecordedRequests(planFolder)).toHaveLength(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("refuses misordered limits naming both numbers, program stops first on hang, and stop reaps child process group", async () => {
    const root = testFolder("pic-limits-");
    const picturesFolder = join(root, "pictures");
    const planFolder = join(root, "plan");
    const home = join(root, "home");
    mkdirSync(picturesFolder, { mode: 0o700, recursive: true });
    mkdirSync(home, { mode: 0o700, recursive: true });
    writeNetworkPlan(planFolder, {
      expectedKey: madeUpKey,
      steps: [{ kind: "hang" }],
    });
    const credentials = new FakeCredentials(
      new Map([["openai-api-key", madeUpKey]]),
      {
        programs: new Map([
          [
            "picture-program",
            {
              command: [process.execPath, testEntryPath, planFolder],
              workingFolder: picturesFolder,
              home,
              envKey: "OPENAI_API_KEY",
              limitMilliseconds: 4500,
              graceMilliseconds: 200,
            },
          ],
          [
            "short-rule",
            {
              command: [process.execPath, testEntryPath, planFolder],
              workingFolder: picturesFolder,
              home,
              envKey: "OPENAI_API_KEY",
              limitMilliseconds: 400,
              graceMilliseconds: 200,
            },
          ],
        ]),
      },
    );

    try {
      const badOrder = new PictureProgramStudio({
        picturesFolder,
        credentials,
        program: "picture-program",
        credential: "openai-api-key",
        limits: { programMilliseconds: 500, studioMilliseconds: 500 },
      });
      const badOrderReq = makeRequest("run-order-001");
      const badOrderAns = await badOrder.draw(
        badOrderReq,
        yesForRequest(badOrderReq),
        never,
      );
      expect(badOrderAns.kind).toBe("refused");
      if (badOrderAns.kind === "refused")
        expect(badOrderAns.cause).toContain("500");

      const shortRule = new PictureProgramStudio({
        picturesFolder,
        credentials,
        program: "short-rule",
        credential: "openai-api-key",
        limits: { programMilliseconds: 400, studioMilliseconds: 1000 },
      });
      const shortRuleReq = makeRequest("run-order-002");
      const shortRuleAns = await shortRule.draw(
        shortRuleReq,
        yesForRequest(shortRuleReq),
        never,
      );
      expect(shortRuleAns.kind).toBe("refused");
      if (shortRuleAns.kind === "refused")
        expect(shortRuleAns.cause).toContain("400");
      expect(readRecordedRequests(planFolder)).toHaveLength(0);

      const hangStudio = new PictureProgramStudio({
        picturesFolder,
        credentials,
        program: "picture-program",
        credential: "openai-api-key",
        limits: { programMilliseconds: 200, studioMilliseconds: 4800 },
      });
      const hangReq = makeRequest("run-hang-001");
      const hangAns = await hangStudio.draw(
        hangReq,
        yesForRequest(hangReq),
        never,
      );
      expect(hangAns).toMatchObject({
        kind: "in-doubt",
        causeCode: "no-answer",
        sent: true,
        paid: "unknown",
      });

      const pidFile = join(root, "grandchild.pid");
      const reaperScript = join(root, "spawn-grandchild.ts");
      writeFileSync(
        reaperScript,
        `import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const grand = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
writeFileSync(${JSON.stringify(pidFile)}, String(grand.pid));
process.on("SIGTERM", () => {});
setInterval(() => {}, 1000);
`,
      );
      const groupCreds = new FakeCredentials(
        new Map([["openai-api-key", madeUpKey]]),
        {
          programs: new Map([
            [
              "hanging-group",
              {
                command: [process.execPath, reaperScript],
                workingFolder: picturesFolder,
                home,
                envKey: "OPENAI_API_KEY",
                limitMilliseconds: 4500,
                graceMilliseconds: 150,
              },
            ],
          ]),
        },
      );
      const controller = new AbortController();
      const running = groupCreds.runProgram({
        program: "hanging-group",
        credential: "openai-api-key",
        longerThanMilliseconds: 100,
        signal: controller.signal,
      });
      await waitForPath(pidFile);
      const grandPid = Number(readFileSync(pidFile, "utf8").trim());
      controller.abort();
      const stopResult = await running;
      expect(stopResult).toEqual({ kind: "stopped", by: "signal" });
      let grandAlive = true;
      try {
        process.kill(grandPid, 0);
      } catch {
        grandAlive = false;
      }
      expect(grandAlive).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
