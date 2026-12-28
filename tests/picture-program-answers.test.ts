import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { RunKey } from "../src/artifact/rules.ts";
import type { ImageRequest } from "../src/concept/rules.ts";
import { PictureProgramStudio } from "../src/image-studio/image-studio.ts";
import { FakeCredentials } from "./support/fakes/credentials.ts";
import { createPictureBytes } from "./support/picture-bytes.ts";
import {
  readRecordedRequests,
  writeNetworkPlan,
  type FakeNetworkStep,
} from "./support/picture-program-plan.ts";
import { yesForRequest } from "./support/picture-program-setup.ts";
import { testFolder } from "./support/test-folder.ts";

const fixtureProvenance =
  "written from OpenAI's guide on 27 December 2026, not recorded";
const testEntryPath = resolve(
  import.meta.dir,
  "./support/picture-program-test-entry.ts",
);
const madeUpKey = "made-up-key-0001";
const never = new AbortController().signal;

function makeRunKey(label: string): RunKey {
  const parsed = RunKey.parse(label);
  if (!parsed.ok) throw new Error(parsed.cause);
  return parsed.value;
}

function makeRequest(runLabel: string): ImageRequest {
  return {
    run: makeRunKey(runLabel),
    caption: "Low tide, high hopes",
    prompt: "A crab holds an umbrella beside a wide beach.",
    size: "1024x1536",
    quality: "medium",
    references: [],
  };
}

function okFixture(b64: string, includeUsage: boolean): FakeNetworkStep {
  const body = includeUsage
    ? {
        created: 1735286400,
        model: "gpt-image-2.6-sunburst",
        data: [{ b64_json: b64 }],
        usage: {
          input_tokens: 1500,
          input_tokens_details: { text_tokens: 500, image_tokens: 1000 },
          output_tokens: 3000,
          total_tokens: 4500,
        },
      }
    : {
        created: 1735286400,
        model: "gpt-image-2.6-sunburst",
        data: [{ b64_json: b64 }],
      };
  return {
    kind: "response",
    status: 200,
    requestId: "req_2026_12_27_ans",
    bodyText: JSON.stringify(body),
  };
}

describe(`picture program answer classification (${fixtureProvenance})`, () => {
  test("every HTTP error, moderation block, unusable picture and connection failure maps to the SPEC table without echoing OpenAI messages", async () => {
    const sentinel = "SECRET_PROMPT_ECHO_NEVER_COPY";
    const bigPng = createPictureBytes({
      width: 2001,
      height: 2000,
      colorType: 0,
      bitDepth: 1,
      interlace: 0,
    });
    const cases: readonly {
      readonly run: string;
      readonly step: FakeNetworkStep;
      readonly expected: Record<string, unknown>;
    }[] = [
      {
        run: "run-case-01",
        step: okFixture("not-a-png", true),
        expected: {
          kind: "failed",
          causeCode: "picture-unusable",
          paid: "yes",
        },
      },
      {
        run: "run-case-02",
        step: okFixture("not-a-png", false),
        expected: {
          kind: "failed",
          causeCode: "picture-unusable",
          paid: "unknown",
        },
      },
      {
        run: "run-case-03",
        step: okFixture(Buffer.from(bigPng).toString("base64"), false),
        expected: {
          kind: "failed",
          causeCode: "picture-unusable",
          paid: "unknown",
        },
      },
      {
        run: "run-case-04",
        step: { kind: "oversized", status: 200, bytes: 33 * 1024 * 1024 },
        expected: {
          kind: "failed",
          causeCode: "picture-unusable",
          paid: "unknown",
        },
      },
      {
        run: "run-case-05",
        step: {
          kind: "response",
          status: 400,
          bodyText: JSON.stringify({
            error: {
              type: "image_generation_user_error",
              code: "moderation_blocked",
              message: sentinel,
              moderation_details: {
                moderation_stage: "unknown",
                categories: [
                  "violence",
                  "BAD UPPER",
                  "self-harm/intent",
                  "a",
                  "b",
                  "c",
                  "d",
                  "e",
                  "f",
                  "g",
                  "h",
                  "i",
                ],
              },
            },
          }),
        },
        expected: {
          kind: "blocked",
          stage: null,
          categories: [
            "violence",
            "self-harm/intent",
            "a",
            "b",
            "c",
            "d",
            "e",
            "f",
            "g",
            "h",
          ],
        },
      },
      {
        run: "run-case-06",
        step: {
          kind: "response",
          status: 429,
          bodyText: JSON.stringify({
            error: { code: "credit_balance_exhausted", message: sentinel },
          }),
        },
        expected: { kind: "failed", causeCode: "spending-limit", paid: "no" },
      },
      {
        run: "run-case-07",
        step: {
          kind: "response",
          status: 429,
          bodyText: JSON.stringify({
            error: { type: "insufficient_quota", message: sentinel },
          }),
        },
        expected: { kind: "failed", causeCode: "spending-limit", paid: "no" },
      },
      {
        run: "run-case-08",
        step: {
          kind: "response",
          status: 429,
          bodyText: JSON.stringify({
            error: { code: "rate_limit_exceeded", message: sentinel },
          }),
        },
        expected: { kind: "failed", causeCode: "rate-limited", paid: "no" },
      },
      {
        run: "run-case-09",
        step: {
          kind: "response",
          status: 401,
          bodyText: JSON.stringify({ error: { message: sentinel } }),
        },
        expected: { kind: "failed", causeCode: "key-refused", paid: "no" },
      },
      {
        run: "run-case-10",
        step: {
          kind: "response",
          status: 400,
          bodyText: JSON.stringify({ error: { message: sentinel } }),
        },
        expected: { kind: "failed", causeCode: "request-refused", paid: "no" },
      },
      {
        run: "run-case-11",
        step: {
          kind: "response",
          status: 418,
          bodyText: JSON.stringify({ error: { message: sentinel } }),
        },
        expected: { kind: "failed", causeCode: "request-refused", paid: "no" },
      },
      {
        run: "run-case-12",
        step: {
          kind: "response",
          status: 503,
          bodyText: JSON.stringify({
            error: { code: "server_is_overloaded", message: sentinel },
          }),
        },
        expected: {
          kind: "failed",
          causeCode: "server-error",
          paid: "unknown",
        },
      },
      {
        run: "run-case-13",
        step: { kind: "response", status: 204, bodyText: "" },
        expected: {
          kind: "failed",
          causeCode: "answer-unknown",
          paid: "unknown",
        },
      },
      {
        run: "run-case-14",
        step: { kind: "drop-before" },
        expected: {
          kind: "in-doubt",
          causeCode: "connection-lost",
          paid: "unknown",
        },
      },
      {
        run: "run-case-15",
        step: { kind: "drop-during", status: 200, partialBody: '{"data":' },
        expected: {
          kind: "in-doubt",
          causeCode: "connection-lost",
          paid: "unknown",
        },
      },
    ];

    const root = testFolder("pic-ans-");
    const picturesFolder = join(root, "pictures");
    const planFolder = join(root, "plan");
    const home = join(root, "home");
    mkdirSync(picturesFolder, { mode: 0o700, recursive: true });
    mkdirSync(home, { mode: 0o700, recursive: true });
    writeNetworkPlan(planFolder, {
      expectedKey: madeUpKey,
      steps: cases.map((entry) => entry.step),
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
      for (const entry of cases) {
        const req = makeRequest(entry.run);
        const answer = await studio.draw(req, yesForRequest(req), never);
        expect(answer).toMatchObject(entry.expected);
        expect(JSON.stringify(answer)).not.toContain(sentinel);
        const resultText = readFileSync(
          join(picturesFolder, entry.run, "result.json"),
          "utf8",
        );
        expect(resultText).not.toContain(sentinel);
      }
      expect(readRecordedRequests(planFolder)).toHaveLength(cases.length);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
