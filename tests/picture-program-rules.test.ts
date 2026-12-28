import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { RunKey } from "../src/artifact/rules.ts";
import type { ImageRequest, ImageSize } from "../src/concept/rules.ts";
import { PictureProgramStudio } from "../src/image-studio/image-studio.ts";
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
import { FakeCredentials } from "./support/fakes/credentials.ts";
import { createPictureBytes } from "./support/picture-bytes.ts";
import {
  readRecordedRequests,
  writeNetworkPlan,
  type FakeNetworkStep,
} from "./support/picture-program-plan.ts";
import {
  baseNowMilliseconds,
  yesForRequest,
} from "./support/picture-program-setup.ts";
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

function allFilesUnder(folder: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(folder)) {
    const full = join(folder, name);
    if (statSync(full).isDirectory()) out.push(...allFilesUnder(full));
    else out.push(full);
  }
  return out;
}

describe("picture program generated property test", () => {
  test("random requests and answers keep invariants across the class (seed 20261227)", async () => {
    const seed = 20261227;
    let state = seed >>> 0;
    const nextInt = (max: number) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state % max;
    };
    const sizes: readonly ImageSize[] = ["1024x1024", "1024x1536", "1536x1024"];
    const roles = ["style", "character", "prop", "place"] as const;
    const answerPool: readonly FakeNetworkStep[] = [
      {
        kind: "response",
        status: 200,
        requestId: "req_prop_ok",
        bodyText: JSON.stringify({
          created: 1735286400,
          model: "gpt-image-2.6-sunburst",
          data: [{ b64_json: Buffer.from(samplePng).toString("base64") }],
          usage: {
            input_tokens: 100,
            input_tokens_details: { text_tokens: 50, image_tokens: 50 },
            output_tokens: 1000,
            total_tokens: 1100,
          },
        }),
      },
      {
        kind: "response",
        status: 400,
        bodyText: JSON.stringify({
          error: {
            code: "moderation_blocked",
            moderation_details: {
              moderation_stage: "input",
              categories: ["hate"],
            },
          },
        }),
      },
      {
        kind: "response",
        status: 429,
        bodyText: JSON.stringify({ error: { code: "rate_limit_exceeded" } }),
      },
      {
        kind: "response",
        status: 500,
        bodyText: JSON.stringify({ error: { type: "server_error" } }),
      },
      { kind: "drop-before" },
    ];

    const root = testFolder("pic-prop-");
    const picturesFolder = join(root, "pictures");
    const planFolder = join(root, "plan");
    const home = join(root, "home");
    mkdirSync(picturesFolder, { mode: 0o700, recursive: true });
    mkdirSync(home, { mode: 0o700, recursive: true });

    const trials = 10;
    const steps: FakeNetworkStep[] = [];
    for (let i = 0; i < trials; i += 1) {
      const picked = answerPool[nextInt(answerPool.length)];
      if (picked !== undefined) steps.push(picked);
    }
    writeNetworkPlan(planFolder, { expectedKey: madeUpKey, steps });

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
      const base64Key = Buffer.from(madeUpKey).toString("base64");
      for (let i = 0; i < trials; i += 1) {
        const refCount = nextInt(5);
        const references = Array.from({ length: refCount }, (_, r) => {
          const bytes = createPictureBytes({
            width: 4 + r,
            height: 4 + r,
            colorType: 6,
            bitDepth: 8,
            interlace: 0,
            seed: i * 10 + r + 1,
          });
          return {
            role: roles[r % roles.length] ?? "style",
            sha256: sha256Of(bytes),
            bytes,
          };
        });
        const request: ImageRequest = {
          run: makeRunKey(`run-prop-${String(seed)}-${String(i)}`),
          caption: `Generated caption ${String(i)}`,
          prompt: `Generated prompt ${String(i)}`,
          size: sizes[nextInt(sizes.length)] ?? "1024x1024",
          quality: "medium",
          references,
        };
        const yes = yesForRequest(request);
        const before = readRecordedRequests(planFolder).length;
        const first = await studio.draw(request, yes, never);
        const afterFirst = readRecordedRequests(planFolder).length;
        expect(afterFirst - before).toBeLessThanOrEqual(1);
        expect(["done", "blocked", "failed", "in-doubt"]).toContain(first.kind);
        const looked = await studio.look(request.run);
        expect<unknown>(looked).toEqual(first);
        const second = await studio.draw(request, yes, never);
        expect(second).toEqual(first);
        expect(readRecordedRequests(planFolder).length).toBe(afterFirst);
        expect(existsSync(join(picturesFolder, request.run.text, "sent"))).toBe(
          true,
        );
        expect(
          existsSync(join(picturesFolder, request.run.text, "result.json")),
        ).toBe(true);
      }
      for (const file of allFilesUnder(picturesFolder)) {
        const text = readFileSync(file, "utf8");
        expect(text).not.toContain(madeUpKey);
        expect(text).not.toContain(base64Key);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("damaging, removing or swapping staged Run files sends at most one request, none on failed checks, and never says unsent after sent (seed 20261228)", async () => {
    const seed = 20261228;
    process.stdout.write(`picture-program-rules seed=${String(seed)}\n`);
    let state = seed >>> 0;
    const nextInt = (max: number) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state % max;
    };
    const root = testFolder("pic-prop-tamper-");
    const picturesFolder = join(root, "pictures");
    mkdirSync(picturesFolder, { mode: 0o700, recursive: true });
    const otherRun = makeRunKey("run-prop-other");
    const otherFolder = join(picturesFolder, otherRun.text);
    mkdirSync(otherFolder, { mode: 0o700, recursive: true });
    const otherReq: ImageRequest = {
      run: otherRun,
      caption: "Other caption",
      prompt: "Other prompt",
      size: "1024x1024",
      quality: "medium",
      references: [
        { role: "style", sha256: sha256Of(samplePng), bytes: samplePng },
      ],
    };
    const otherReqBytes = jsonRecordBytes(
      requestRecordJson(requestRecordFrom(otherReq)),
    );
    const otherYesBytes = new TextEncoder().encode(
      yesForRequest(otherReq).planText,
    );
    writeRunBytes(otherFolder, "given-1", samplePng);
    writeRunBytes(otherFolder, "request.json", otherReqBytes);
    writeRunBytes(otherFolder, "yes.json", otherYesBytes);
    createSentBytes(otherFolder);
    const otherNextBytes = jsonRecordBytes(
      nextRecordJson({
        version: 2,
        run: otherRun,
        requestSha256: sha256Of(otherReqBytes),
        yesSha256: sha256Of(otherYesBytes),
        deadlineMilliseconds: 1000,
        goodUntilMilliseconds: baseNowMilliseconds + 60_000,
      }),
    );
    const files = ["next.json", "request.json", "yes.json", "given-1"] as const;
    const actions = ["damage", "remove", "swap", "pre-sent"] as const;
    try {
      for (let i = 0; i < 24; i += 1) {
        const run = makeRunKey(`run-tamper-${String(seed)}-${String(i)}`);
        const runFolder = join(picturesFolder, run.text);
        mkdirSync(runFolder, { mode: 0o700, recursive: true });
        const refBytes = createPictureBytes({
          width: 6,
          height: 6,
          colorType: 6,
          bitDepth: 8,
          interlace: 0,
          seed: i + 1,
        });
        const request: ImageRequest = {
          run,
          caption: `Caption ${String(i)}`,
          prompt: `Prompt ${String(i)}`,
          size: "1024x1024",
          quality: "medium",
          references: [
            { role: "style", sha256: sha256Of(refBytes), bytes: refBytes },
          ],
        };
        const reqBytes = jsonRecordBytes(
          requestRecordJson(requestRecordFrom(request)),
        );
        const yes = yesForRequest(request);
        writeRunBytes(runFolder, "given-1", refBytes);
        writeRunBytes(runFolder, "request.json", reqBytes);
        writeRunBytes(
          runFolder,
          "yes.json",
          new TextEncoder().encode(yes.planText),
        );
        writeRunBytes(
          picturesFolder,
          "next.json",
          jsonRecordBytes(
            nextRecordJson({
              version: 2,
              run,
              requestSha256: sha256Of(reqBytes),
              yesSha256: yes.sha256,
              deadlineMilliseconds: 1000,
              goodUntilMilliseconds: baseNowMilliseconds + 60_000,
            }),
          ),
        );
        const target = files[nextInt(files.length)] ?? "request.json";
        const action = actions[nextInt(actions.length)] ?? "damage";
        const targetPath =
          target === "next.json"
            ? join(picturesFolder, "next.json")
            : join(runFolder, target);
        if (action === "pre-sent") createSentBytes(runFolder);
        else if (action === "remove") rmSync(targetPath);
        else if (action === "damage") writeFileSync(targetPath, "{damaged");
        else if (target === "next.json")
          writeFileSync(targetPath, otherNextBytes);
        else if (target === "request.json")
          writeFileSync(targetPath, otherReqBytes);
        else if (target === "yes.json")
          writeFileSync(targetPath, otherYesBytes);
        else writeFileSync(targetPath, samplePng);

        let sentRequests = 0;
        const code = await runPictureProgram({
          folder: picturesFolder,
          env: { OPENAI_API_KEY: madeUpKey },
          signal: never,
          now: () => baseNowMilliseconds,
          call: () => {
            sentRequests += 1;
            return Promise.resolve(
              Response.json({
                model: "gpt-image-2.6-sunburst",
                data: [{ b64_json: Buffer.from(samplePng).toString("base64") }],
              }),
            );
          },
        });
        expect(sentRequests, `seed ${String(seed)} trial ${String(i)}`).toBe(0);
        expect(code, `seed ${String(seed)} trial ${String(i)}`).toBe(3);
        const studio = new PictureProgramStudio({
          picturesFolder,
          credentials: {
            lease: (credential) =>
              Promise.resolve({ kind: "missing", credential }),
            runProgram: () => Promise.resolve({ kind: "ended" }),
          },
          program: "picture-program",
          credential: "openai-api-key",
          now: () => baseNowMilliseconds,
        });
        if (existsSync(join(runFolder, "sent"))) {
          const looked = await studio.look(run);
          expect(
            looked.kind,
            `seed ${String(seed)} trial ${String(i)}`,
          ).not.toBe("not-sent");
          expect(
            existsSync(join(runFolder, "unsent.json")),
            `seed ${String(seed)} trial ${String(i)}`,
          ).toBe(false);
        }
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
