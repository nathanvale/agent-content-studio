import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RunKey } from "../src/artifact/rules.ts";
import { Catalogue } from "../src/catalogue/catalogue.ts";
import { runMeme } from "../src/commands/meme-run.ts";
import {
  planTextOf,
  type ImageRequest,
  type ImageRunStudio,
} from "../src/concept/rules.ts";
import { runPictureProgram } from "../src/image-studio/picture-program.ts";
import {
  nextRecordJson,
  requestRecordFrom,
  requestRecordJson,
} from "../src/image-studio/rules.ts";
import {
  jsonRecordBytes,
  writeRunBytes,
} from "../src/image-studio/run-folder.ts";
import { sha256Of } from "../src/keep/rules.ts";
import type { ImageYes } from "../src/shared/ports.ts";
import { FakeImageStudio } from "./support/fakes/image-studio.ts";
import { planMeme, setTestSpendingCap } from "./support/meme.ts";
import { createPictureBytes } from "./support/picture-bytes.ts";
import {
  baseNowMilliseconds,
  madeUpKey,
  never,
  pictureProgramSetup,
  pictureRequestFor,
  yesForRequest,
} from "./support/picture-program-setup.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

const pngA = createPictureBytes({
  width: 4,
  height: 4,
  colorType: 6,
  bitDepth: 8,
  interlace: 0,
  seed: 11,
});
const pngB = createPictureBytes({
  width: 4,
  height: 4,
  colorType: 6,
  bitDepth: 8,
  interlace: 0,
  seed: 22,
});

function makeRunKey(label: string): RunKey {
  const parsed = RunKey.parse(label);
  if (!parsed.ok) throw new Error(parsed.cause);
  return parsed.value;
}

function twoRefRequest(label: string): ImageRequest {
  return {
    ...pictureRequestFor(label),
    references: [
      { role: "style", sha256: sha256Of(pngA), bytes: pngA },
      { role: "character", sha256: sha256Of(pngB), bytes: pngB },
    ],
  };
}

async function programSends(
  request: ImageRequest,
  yes: ImageYes,
  nextRun: RunKey = request.run,
): Promise<{ readonly code: number; readonly requests: number }> {
  const h = pictureProgramSetup();
  try {
    const runFolder = join(h.picturesFolder, nextRun.text);
    mkdirSync(runFolder, { mode: 0o700, recursive: true });
    const requestBytes = jsonRecordBytes(
      requestRecordJson(requestRecordFrom(request)),
    );
    request.references.forEach((reference, index) => {
      writeRunBytes(runFolder, `given-${String(index + 1)}`, reference.bytes);
    });
    writeRunBytes(runFolder, "request.json", requestBytes);
    writeRunBytes(
      runFolder,
      "yes.json",
      new TextEncoder().encode(yes.planText),
    );
    writeRunBytes(
      h.picturesFolder,
      "next.json",
      jsonRecordBytes(
        nextRecordJson({
          version: 2,
          run: nextRun,
          requestSha256: sha256Of(requestBytes),
          yesSha256: yes.sha256,
          deadlineMilliseconds: 1000,
          goodUntilMilliseconds: baseNowMilliseconds + 60_000,
        }),
      ),
    );
    let requests = 0;
    const code = await runPictureProgram({
      folder: h.picturesFolder,
      env: { OPENAI_API_KEY: madeUpKey },
      signal: never,
      now: () => baseNowMilliseconds,
      call: () => {
        requests += 1;
        return Promise.resolve(new Response("{}", { status: 500 }));
      },
    });
    return { code, requests };
  } finally {
    h.cleanup();
  }
}

describe("C: yes is checked against the request in both Adapter and program", () => {
  const mismatches: readonly [string, (req: ImageRequest) => ImageYes][] = [
    [
      "different run",
      (req) => yesForRequest({ ...req, run: makeRunKey("run-other-key") }),
    ],
    ["different caption", (req) => yesForRequest({ ...req, caption: "Other" })],
    ["different prompt", (req) => yesForRequest({ ...req, prompt: "Other" })],
    ["different size", (req) => yesForRequest({ ...req, size: "1536x1024" })],
    [
      "different quality",
      (req) => {
        const planText = yesForRequest(req).planText.replace(
          '"quality":"medium"',
          '"quality":"high"',
        );
        return {
          sha256: sha256Of(new TextEncoder().encode(planText)),
          planText,
        };
      },
    ],
    [
      "different reference role",
      (req) =>
        yesForRequest({
          ...req,
          references: [
            { role: "prop", sha256: sha256Of(pngA), bytes: pngA },
            { role: "character", sha256: sha256Of(pngB), bytes: pngB },
          ],
        }),
    ],
    [
      "different reference digest",
      (req) =>
        yesForRequest({
          ...req,
          references: [
            { role: "style", sha256: "0".repeat(64), bytes: pngA },
            { role: "character", sha256: sha256Of(pngB), bytes: pngB },
          ],
        }),
    ],
    [
      "swapped reference order",
      (req) =>
        yesForRequest({
          ...req,
          references: [
            { role: "character", sha256: sha256Of(pngB), bytes: pngB },
            { role: "style", sha256: sha256Of(pngA), bytes: pngA },
          ],
        }),
    ],
    [
      "one more reference",
      (req) =>
        yesForRequest({
          ...req,
          references: [
            ...req.references,
            { role: "prop", sha256: sha256Of(pngA), bytes: pngA },
          ],
        }),
    ],
    [
      "non-openai imageStudio",
      (req) =>
        yesForRequest(req, {
          kind: "studio",
          studio: "other-studio",
        } satisfies ImageRunStudio),
    ],
    [
      "digest does not hash planText",
      (req) => ({ ...yesForRequest(req), sha256: "0".repeat(64) }),
    ],
  ];

  test.each(mismatches)(
    "C1: Adapter refuses %s before writing anything",
    async (_label, makeBadYes) => {
      const h = pictureProgramSetup();
      try {
        const request = twoRefRequest("run-c1-adapter");
        const badYes = makeBadYes(request);
        const answer = await h.studio.draw(request, badYes, never);
        expect(answer).toMatchObject({ kind: "refused" });
        if (answer.kind === "refused") {
          expect(answer.repair).toContain("meme make plan");
          expect(answer.cause).not.toContain(request.prompt);
        }
        expect(h.requests()).toBe(0);
        expect(existsSync(join(h.picturesFolder, "next.json"))).toBe(false);
        expect(existsSync(join(h.picturesFolder, request.run.text))).toBe(
          false,
        );
      } finally {
        h.cleanup();
      }
    },
  );

  test.each(mismatches)(
    "C1: program sends nothing for %s, with every other input good",
    async (_label, makeBadYes) => {
      const request = twoRefRequest("run-c1-program");
      expect(await programSends(request, yesForRequest(request))).toEqual({
        code: 0,
        requests: 1,
      });
      expect(await programSends(request, makeBadYes(request))).toEqual({
        code: 3,
        requests: 0,
      });
    },
  );

  test("C1: program sends nothing when request.json and its yes name another Run", async () => {
    const request = twoRefRequest("run-c1-named");
    expect(
      await programSends(
        request,
        yesForRequest(request),
        makeRunKey("run-c1-folder"),
      ),
    ).toEqual({ code: 3, requests: 0 });
  });

  test("C2: missing or changed yes.json sends nothing", async () => {
    const h = pictureProgramSetup();
    try {
      const missingReq = pictureRequestFor("run-c2-missing");
      h.changeBeforeProgram(() => {
        rmSync(join(h.picturesFolder, missingReq.run.text, "yes.json"));
      });
      const missingAns = await h.studio.draw(
        missingReq,
        yesForRequest(missingReq),
        never,
      );
      expect(missingAns.kind).toBe("refused");
      if (missingAns.kind === "refused")
        expect(missingAns.cause).toContain("yes");
      expect(h.requests()).toBe(0);

      const changedReq = pictureRequestFor("run-c2-changed");
      h.changeBeforeProgram(() => {
        writeFileSync(
          join(h.picturesFolder, changedReq.run.text, "yes.json"),
          `${yesForRequest(changedReq).planText} `,
        );
      });
      const changedAns = await h.studio.draw(
        changedReq,
        yesForRequest(changedReq),
        never,
      );
      expect(changedAns.kind).toBe("refused");
      expect(h.requests()).toBe(0);
    } finally {
      h.cleanup();
    }
  });

  test("C3: runMeme passes the digest given to it, not a recomputed one", async () => {
    const root = testFolder("pic-c3-");
    const catalogue = new Catalogue(join(root, "state"));
    const fake = new FakeImageStudio();
    const request = pictureRequestFor("run-c3-typed");
    const planText = yesForRequest(request).planText;
    const typedDigest = "1".repeat(64);
    try {
      await setTestSpendingCap(catalogue);
      await runMeme(
        {
          record: async (_effect, op, readBack) => {
            const result = await op();
            await readBack(result);
            return result;
          },
          notNeeded: () => Promise.resolve(),
        },
        {
          studio: fake,
          imageStudio: { kind: "studio", studio: fake.capabilities.studio },
          catalogue,
          clock: {
            now: () => 0,
            wait: () => Promise.resolve(),
            localName: "UTC",
          },
          composed: {
            finishedPrompt: request.prompt,
            settings: {
              archetypes: [{ name: "meme-image", version: null }],
              packs: [],
              profile: null,
              values: [],
            },
            style: null,
            items: [],
            lensCheck: "none",
            offLimits: [],
            packEntries: [],
            plannedImages: [],
          },
          request,
          requestSha256: sha256Of(new TextEncoder().encode(planText)),
          yes: { sha256: typedDigest, planText },
          conceptBytes: new TextEncoder().encode("{}"),
          answerPicture: null,
          askedBy: undefined,
          signal: never,
        },
      );
      expect(fake.lastYes?.sha256).toBe(typedDigest);
      expect(fake.lastYes?.planText).toBe(planText);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("C3: meme make passes the digest the person typed and the plan text it stands for", async () => {
    const fake = new FakeImageStudio();
    const studio = skeleton({ imageStudio: fake });
    await setTestSpendingCap(studio.stateRoot);
    const planned = await planMeme(studio);
    await studio.run(planned.yes);
    expect(planned.yes).toContain(fake.lastYes?.sha256 ?? "no yes was passed");
    expect(
      sha256Of(new TextEncoder().encode(fake.lastYes?.planText ?? "")),
    ).toBe(fake.lastYes?.sha256 ?? "no yes was passed");
  });

  test("C4: no word of the plan text leaves in the outgoing request or refusal messages", async () => {
    const h = pictureProgramSetup();
    const secretPlanWord = "PLAN_ONLY_SENTINEL_WORD_99";
    const request = pictureRequestFor("run-c4-no-leak");
    const planText = planTextOf(
      request,
      { kind: "studio", studio: "openai" },
      {
        archetypes: [{ name: "meme-image", version: 1 }],
        packs: [],
        items: [
          {
            list: "props",
            key: "umbrella",
            looksLike: secretPlanWord,
          },
        ],
      },
    );
    const yes: ImageYes = {
      sha256: sha256Of(new TextEncoder().encode(planText)),
      planText,
    };
    let capturedBody = "";
    h.answerWith((init) => {
      capturedBody = typeof init.body === "string" ? init.body : "";
      return Response.json({
        model: "gpt-image-2.6-sunburst",
        data: [{ b64_json: Buffer.from(pngA).toString("base64") }],
      });
    });
    try {
      const badAns = await h.studio.draw(
        request,
        { sha256: "0".repeat(64), planText },
        never,
      );
      expect(badAns.kind).toBe("refused");
      expect(JSON.stringify(badAns)).not.toContain(secretPlanWord);

      const okAns = await h.studio.draw(request, yes, never);
      expect(okAns.kind).toBe("done");
      expect(capturedBody).not.toContain(secretPlanWord);
      expect(capturedBody).not.toContain(yes.sha256);
    } finally {
      h.cleanup();
    }
  });
});
