import { describe, expect, test } from "bun:test";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { RunKey } from "../src/artifact/rules.ts";
import type { ImageReference, ImageRequest } from "../src/concept/rules.ts";
import { PictureProgramStudio } from "../src/image-studio/image-studio.ts";
import {
  runPictureProgramEntry,
  runPictureProgram,
} from "../src/image-studio/picture-program.ts";
import { parseResultRecord } from "../src/image-studio/result-rules.ts";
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

const fixtureProvenance =
  "written from OpenAI's guide on 27 December 2026, not recorded";
const testEntryPath = resolve(
  import.meta.dir,
  "./support/picture-program-test-entry.ts",
);
const madeUpKey = "made-up-key-0001";
const never = new AbortController().signal;

const samplePng = createPictureBytes({
  width: 8,
  height: 6,
  colorType: 6,
  bitDepth: 8,
  interlace: 0,
});

function makeRunKey(label: string): RunKey {
  const parsed = RunKey.parse(label);
  if (!parsed.ok) throw new Error(parsed.cause);
  return parsed.value;
}

function makeReference(
  seed: number,
  role: ImageReference["role"],
): ImageReference {
  const bytes = createPictureBytes({
    width: 12,
    height: 10,
    colorType: 6,
    bitDepth: 8,
    interlace: 0,
    seed,
  });
  return { role, sha256: sha256Of(bytes), bytes };
}

function makeRequest(
  runLabel: string,
  overrides: Partial<ImageRequest> = {},
): ImageRequest {
  return {
    run: makeRunKey(runLabel),
    caption: "Low tide, high hopes",
    prompt: "A crab holds an umbrella beside a wide beach.",
    size: "1024x1536",
    quality: "medium",
    references: [],
    ...overrides,
  };
}

function okFixture(includeUsage = true): FakeNetworkStep {
  const b64 = Buffer.from(samplePng).toString("base64");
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
    requestId: "req_2026_12_27_ok",
    bodyText: JSON.stringify(body),
  };
}

function setupHarness(steps: readonly FakeNetworkStep[]) {
  const root = testFolder("pic-req-");
  const picturesFolder = join(root, "pictures");
  const planFolder = join(root, "plan");
  const home = join(root, "home");
  mkdirSync(picturesFolder, { mode: 0o700, recursive: true });
  mkdirSync(home, { mode: 0o700, recursive: true });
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
  return {
    root,
    picturesFolder,
    planFolder,
    studio,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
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

describe(`picture program requests and cost (${fixtureProvenance})`, () => {
  test("whole-request comparison for 0, 1 and 4 references, with positive control on prompt change", async () => {
    const h = setupHarness([
      okFixture(),
      okFixture(),
      okFixture(),
      okFixture(),
    ]);
    try {
      const zeroReq = makeRequest("run-zero-001");
      expect(
        (await h.studio.draw(zeroReq, yesForRequest(zeroReq), never)).kind,
      ).toBe("done");
      const changedReq = makeRequest("run-zero-002", {
        prompt: "A different beach scene.",
      });
      expect(
        (await h.studio.draw(changedReq, yesForRequest(changedReq), never))
          .kind,
      ).toBe("done");
      const oneReq = makeRequest("run-one-001", {
        references: [makeReference(11, "style")],
      });
      expect(
        (await h.studio.draw(oneReq, yesForRequest(oneReq), never)).kind,
      ).toBe("done");
      const fourReq = makeRequest("run-four-001", {
        references: [
          makeReference(21, "style"),
          makeReference(22, "character"),
          makeReference(23, "prop"),
          makeReference(24, "place"),
        ],
      });
      expect(
        (await h.studio.draw(fourReq, yesForRequest(fourReq), never)).kind,
      ).toBe("done");

      const recorded = readRecordedRequests(h.planFolder);
      expect(recorded).toHaveLength(4);
      const [r0, r0Changed, r1, r4] = recorded;
      if (!r0 || !r0Changed || !r1 || !r4) throw new Error("Missing records.");

      expect(r0.url).toBe("https://api.openai.com/v1/images/generations");
      expect(r0.method).toBe("POST");
      expect(r0.redirect).toBe("error");
      expect(r0.keyMatched).toBe(true);
      expect(r0.sentExistsAtCall).toBe(true);
      expect(r0.envKeys).toEqual(["HOME", "LANG", "OPENAI_API_KEY", "PATH"]);
      expect(JSON.parse(r0.bodyText)).toEqual({
        model: "gpt-image-2.6-sunburst",
        prompt: `${zeroReq.prompt}\nLetter this caption in the picture, exactly as written: "${zeroReq.caption}"`,
        size: "1024x1536",
        quality: "medium",
        n: 1,
        output_format: "png",
        moderation: "auto",
      });
      for (const { headers, method, redirect, keyMatched } of recorded)
        expect({ headers, method, redirect, keyMatched }).toEqual({
          headers: {
            authorization: "Bearer <key>",
            "content-type": "application/json",
          },
          method: "POST",
          redirect: "error",
          keyMatched: true,
        });
      expect(r0.bodyText).not.toContain("run-zero-001");
      expect(r0Changed.bodyText).not.toBe(r0.bodyText);

      expect(r1.url).toBe("https://api.openai.com/v1/images/edits");
      expect(r1.redirect).toBe("error");
      const editsBodyFor = (run: string, count: number) => ({
        model: "gpt-image-2.6-sunburst",
        prompt: `${zeroReq.prompt}\nLetter this caption in the picture, exactly as written: "${zeroReq.caption}"`,
        size: "1024x1536",
        quality: "medium",
        n: 1,
        output_format: "png",
        moderation: "auto",
        images: Array.from({ length: count }, (_, index) => ({
          image_url: `data:image/png;base64,${readFileSync(
            join(h.picturesFolder, run, `ref-${String(index + 1)}.png`),
          ).toString("base64")}`,
        })),
        store: false,
      });
      expect(JSON.parse(r1.bodyText)).toEqual(editsBodyFor("run-one-001", 1));
      expect(r1.bodyText).not.toContain("run-one-001");
      expect(r1.bodyText).not.toContain("given-1");
      expect(r1.bodyText).not.toContain("style");

      expect(r4.url).toBe("https://api.openai.com/v1/images/edits");
      expect(JSON.parse(r4.bodyText)).toEqual(editsBodyFor("run-four-001", 4));

      const base64Key = Buffer.from(madeUpKey).toString("base64");
      for (const file of allFilesUnder(h.root)) {
        if (file.endsWith("plan.json")) continue;
        const text = readFileSync(file, "utf8");
        expect(text).not.toContain(madeUpKey);
        expect(text).not.toContain(base64Key);
      }
    } finally {
      h.cleanup();
    }
  });

  test("cost rounds up to a tenth of a cent from usage, and falls back to estimate when usage is absent", async () => {
    const h = setupHarness([okFixture(true), okFixture(false)]);
    try {
      const costReq1 = makeRequest("run-cost-001");
      const withUsage = await h.studio.draw(
        costReq1,
        yesForRequest(costReq1),
        never,
      );
      expect(withUsage.kind).toBe("done");
      if (withUsage.kind === "done" && withUsage.form === "drawn") {
        expect(withUsage.usage.usCents).toBe(10.1);
        expect(withUsage.usage.costFrom).toBe("usage");
      }
      const res1 = parseResultRecord(
        JSON.parse(
          readFileSync(
            join(h.picturesFolder, "run-cost-001", "result.json"),
            "utf8",
          ),
        ),
      );
      expect(res1?.outcome.kind).toBe("done");
      if (res1?.outcome.kind === "done") {
        expect(res1.outcome.costFrom).toBe("usage");
        expect(res1.outcome.costUsCents).toBe(10.1);
      }

      const costReq2 = makeRequest("run-cost-002");
      const noUsage = await h.studio.draw(
        costReq2,
        yesForRequest(costReq2),
        never,
      );
      expect(noUsage.kind).toBe("done");
      if (noUsage.kind === "done" && noUsage.form === "drawn") {
        expect(noUsage.usage.usCents).toBe(10);
        expect(noUsage.usage.costFrom).toBe("estimate");
      }
      const res2 = parseResultRecord(
        JSON.parse(
          readFileSync(
            join(h.picturesFolder, "run-cost-002", "result.json"),
            "utf8",
          ),
        ),
      );
      expect(res2?.outcome.kind).toBe("done");
      if (res2?.outcome.kind === "done") {
        expect(res2.outcome.costFrom).toBe("estimate");
        expect(res2.outcome.tokens).toBeNull();
      }
    } finally {
      h.cleanup();
    }
  });

  test("in-process runPictureProgram and runPictureProgramEntry return 3 on an empty folder", async () => {
    const root = testFolder("pic-inproc-");
    const empty = join(root, "empty");
    mkdirSync(empty, { mode: 0o700, recursive: true });
    try {
      expect(
        await runPictureProgramEntry(
          () => Promise.reject(new Error("never called")),
          empty,
          {},
        ),
      ).toBe(3);
      expect(
        await runPictureProgram({
          folder: empty,
          env: {},
          signal: never,
          now: () => baseNowMilliseconds,
          call: () => Promise.reject(new Error("never called")),
        }),
      ).toBe(3);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
