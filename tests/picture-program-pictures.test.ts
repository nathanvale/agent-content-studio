import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { deflateSync } from "node:zlib";
import { RunKey } from "../src/artifact/rules.ts";
import type { ImageReference, ImageRequest } from "../src/concept/rules.ts";
import { PictureProgramStudio } from "../src/image-studio/image-studio.ts";
import { runPictureProgram } from "../src/image-studio/picture-program.ts";
import { referencePictureFrom } from "../src/image-studio/reference-pictures.ts";
import { parseResultRecord } from "../src/image-studio/result-rules.ts";
import {
  nextRecordJson,
  parseNextRecord,
  parseRequestRecord,
  requestRecordFrom,
  requestRecordJson,
} from "../src/image-studio/rules.ts";
import {
  jsonRecordBytes,
  writeRunBytes,
} from "../src/image-studio/run-folder.ts";
import { sha256Of } from "../src/keep/rules.ts";
import { FakeCredentials } from "./support/fakes/credentials.ts";
import {
  createPictureBytes,
  decodePictureBytes,
  pictureChunk,
  pictureSignature,
} from "./support/picture-bytes.ts";
import {
  readRecordedRequests,
  writeNetworkPlan,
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

const smallPng = createPictureBytes({
  width: 16,
  height: 12,
  colorType: 6,
  bitDepth: 8,
  interlace: 0,
});

function makeRunKey(label: string): RunKey {
  const parsed = RunKey.parse(label);
  if (!parsed.ok) throw new Error(parsed.cause);
  return parsed.value;
}

function makeRequest(
  runLabel: string,
  references: readonly ImageReference[] = [],
): ImageRequest {
  return {
    run: makeRunKey(runLabel),
    caption: "Low tide, high hopes",
    prompt: "A crab holds an umbrella.",
    size: "1024x1024",
    quality: "medium",
    references,
  };
}

function setupStudio() {
  const root = testFolder("pic-refs-");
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
        requestId: "req_pics_0001",
        bodyText: JSON.stringify({
          created: 1735286400,
          model: "gpt-image-2.6-sunburst",
          data: [{ b64_json: Buffer.from(smallPng).toString("base64") }],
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
  return {
    root,
    picturesFolder,
    planFolder,
    studio,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

describe("reference picture cleaning and limits", () => {
  test("strips iCCP colour profile and hidden chunks, fits inside 1024x1024 without enlarging, accepts JPEG and WebP", async () => {
    const iccProfile = new Uint8Array(128);
    iccProfile[3] = 128;
    new TextEncoder().encode("acsp").forEach((byte, index) => {
      iccProfile[36 + index] = byte;
    });
    const iccName = new TextEncoder().encode("sRGB\0");
    const iccCompressed = new Uint8Array(deflateSync(iccProfile));
    const iccpPayload = new Uint8Array(
      iccName.length + 1 + iccCompressed.length,
    );
    iccpPayload.set(iccName, 0);
    iccpPayload[iccName.length] = 0;
    iccpPayload.set(iccCompressed, iccName.length + 1);
    const withHidden = createPictureBytes({
      width: 24,
      height: 16,
      colorType: 6,
      bitDepth: 8,
      interlace: 0,
      includeGamma: true,
      includeSrgb: true,
      extraChunks: [
        { type: "iCCP", data: iccpPayload },
        {
          type: "tEXt",
          data: new TextEncoder().encode("Comment\0secret-note"),
        },
      ],
    });
    const rawReencoded = await new Bun.Image(withHidden).png().bytes();
    expect(decodePictureBytes(rawReencoded).chunks).toContain("iCCP");
    const cleaned = await referencePictureFrom(withHidden);
    expect(cleaned.ok).toBe(true);
    if (!cleaned.ok) throw new Error(cleaned.reason);
    const decoded = decodePictureBytes(cleaned.bytes);
    for (const chunk of decoded.chunks)
      expect(["IHDR", "PLTE", "tRNS", "IDAT", "IEND"]).toContain(chunk);
    expect(decoded.chunks).not.toContain("iCCP");
    expect(decoded.chunks).not.toContain("tEXt");
    const meta = await new Bun.Image(cleaned.bytes).metadata();
    expect(meta.width).toBe(24);
    expect(meta.height).toBe(16);

    const wide = createPictureBytes({
      width: 1200,
      height: 600,
      colorType: 2,
      bitDepth: 8,
      interlace: 0,
    });
    const resized = await referencePictureFrom(wide);
    expect(resized.ok).toBe(true);
    if (!resized.ok) throw new Error(resized.reason);
    const resizedMeta = await new Bun.Image(resized.bytes).metadata();
    expect(resizedMeta.width).toBe(1024);
    expect(resizedMeta.height).toBe(512);

    const jpeg = await new Bun.Image(smallPng).jpeg().bytes();
    const webp = await new Bun.Image(smallPng).webp().bytes();
    expect((await referencePictureFrom(jpeg)).ok).toBe(true);
    expect((await referencePictureFrom(webp)).ok).toBe(true);
    expect(
      (await referencePictureFrom(new TextEncoder().encode("not an image"))).ok,
    ).toBe(false);
  });

  test("refuses 5 references, oversized (>10 MiB), decompression bomb (>40M pixels), wrong digest and symlinks", async () => {
    const h = setupStudio();
    try {
      const fiveRefs = [1, 2, 3, 4, 5].map((seed) => {
        const bytes = createPictureBytes({
          width: 4,
          height: 4,
          colorType: 6,
          bitDepth: 8,
          interlace: 0,
          seed,
        });
        return { role: "prop" as const, sha256: sha256Of(bytes), bytes };
      });
      const fiveReq = makeRequest("run-five-001", fiveRefs);
      const fiveAns = await h.studio.draw(
        fiveReq,
        yesForRequest(fiveReq),
        never,
      );
      expect(fiveAns.kind).toBe("refused");

      const justOverTenMib = new Uint8Array(10 * 1024 * 1024 + 1);
      const overReq = makeRequest("run-over-001", [
        {
          role: "style",
          sha256: sha256Of(justOverTenMib),
          bytes: justOverTenMib,
        },
      ]);
      const overAns = await h.studio.draw(
        overReq,
        yesForRequest(overReq),
        never,
      );
      expect(overAns.kind).toBe("refused");

      const wrongDigestReq = makeRequest("run-bad-digest-001", [
        { role: "style", sha256: "0".repeat(64), bytes: smallPng },
      ]);
      const wrongDigestAns = await h.studio.draw(
        wrongDigestReq,
        yesForRequest(wrongDigestReq),
        never,
      );
      expect(wrongDigestAns.kind).toBe("refused");

      const justUnderTenMibPng = createPictureBytes({
        width: 16,
        height: 16,
        colorType: 6,
        bitDepth: 8,
        interlace: 0,
        afterIend: new Uint8Array(10 * 1024 * 1024 - 4096),
      });
      expect(justUnderTenMibPng.byteLength).toBeLessThan(10 * 1024 * 1024);
      expect(justUnderTenMibPng.byteLength).toBeGreaterThan(9 * 1024 * 1024);
      const underReq = makeRequest("run-under-001", [
        {
          role: "style",
          sha256: sha256Of(justUnderTenMibPng),
          bytes: justUnderTenMibPng,
        },
      ]);
      const underAns = await h.studio.draw(
        underReq,
        yesForRequest(underReq),
        never,
      );
      expect(underAns.kind).toBe("done");

      const ihdr = new Uint8Array(13);
      new DataView(ihdr.buffer).setUint32(0, 6500, false);
      new DataView(ihdr.buffer).setUint32(4, 6500, false);
      ihdr[8] = 1;
      ihdr[9] = 0;
      const zeroScanlines = new Uint8Array(6500 * (1 + Math.ceil(6500 / 8)));
      const bombPng = new Uint8Array(
        Buffer.concat([
          pictureSignature,
          pictureChunk("IHDR", ihdr),
          pictureChunk("IDAT", new Uint8Array(deflateSync(zeroScanlines))),
          pictureChunk("IEND", new Uint8Array(0)),
        ]),
      );
      expect(bombPng.byteLength).toBeLessThan(100 * 1024);
      expect((await referencePictureFrom(bombPng)).ok).toBe(false);
      const bombReq = makeRequest("run-bomb-001", [
        { role: "style", sha256: sha256Of(bombPng), bytes: bombPng },
      ]);
      const bombAns = await h.studio.draw(
        bombReq,
        yesForRequest(bombReq),
        never,
      );
      expect(bombAns.kind).toBe("refused");

      const linkRun = makeRunKey("run-link-001");
      const linkRunFolder = join(h.picturesFolder, linkRun.text);
      mkdirSync(linkRunFolder, { mode: 0o700, recursive: true });
      const targetFile = join(h.root, "outside.png");
      writeFileSync(targetFile, smallPng);
      symlinkSync(targetFile, join(linkRunFolder, "given-1"));
      const linkRequest = makeRequest(linkRun.text, [
        { role: "style", sha256: sha256Of(smallPng), bytes: smallPng },
      ]);
      const linkYes = yesForRequest(linkRequest);
      const reqRec = requestRecordFrom(linkRequest);
      const reqBytes = jsonRecordBytes(requestRecordJson(reqRec));
      writeRunBytes(linkRunFolder, "request.json", reqBytes);
      writeRunBytes(
        linkRunFolder,
        "yes.json",
        new TextEncoder().encode(linkYes.planText),
      );
      writeRunBytes(
        h.picturesFolder,
        "next.json",
        jsonRecordBytes(
          nextRecordJson({
            version: 2,
            run: linkRun,
            requestSha256: sha256Of(reqBytes),
            yesSha256: linkYes.sha256,
            deadlineMilliseconds: 1000,
            goodUntilMilliseconds: baseNowMilliseconds + 60_000,
          }),
        ),
      );
      let called = false;
      const linkCode = await runPictureProgram({
        folder: h.picturesFolder,
        env: { OPENAI_API_KEY: madeUpKey },
        signal: never,
        now: () => baseNowMilliseconds,
        call: () => {
          called = true;
          return Promise.reject(new Error("should not call"));
        },
      });
      expect(linkCode).toBe(3);
      expect(called).toBe(false);
      expect(readRecordedRequests(h.planFolder)).toHaveLength(1);
    } finally {
      h.cleanup();
    }
  });

  test("refuses damaged, extra-field, wrong-run and open-permission folders and JSON files", async () => {
    const validNext = {
      version: 2,
      run: "run-json-001",
      requestSha256: "a".repeat(64),
      yesSha256: "b".repeat(64),
      deadlineMilliseconds: 1000,
      goodUntilMilliseconds: baseNowMilliseconds + 60_000,
    };
    expect(parseNextRecord(validNext)).toBeDefined();
    expect(parseNextRecord({ ...validNext, version: 1 })).toBeUndefined();
    expect(parseNextRecord({ ...validNext, extra: true })).toBeUndefined();
    expect(
      parseNextRecord({ ...validNext, deadlineMilliseconds: 0 }),
    ).toBeUndefined();
    expect(
      parseNextRecord({ ...validNext, deadlineMilliseconds: 240_001 }),
    ).toBeUndefined();

    const validReq = {
      version: 1,
      run: "run-json-001",
      caption: "Hi",
      prompt: "Scene",
      size: "1024x1024",
      quality: "medium",
      references: [],
    };
    expect(parseRequestRecord(validReq)).toBeDefined();
    expect(parseRequestRecord({ ...validReq, extra: 1 })).toBeUndefined();
    expect(
      parseRequestRecord({ ...validReq, quality: "high" }),
    ).toBeUndefined();

    const validRes = {
      version: 1,
      run: "run-json-001",
      requestSha256: "a".repeat(64),
      bodySha256: "b".repeat(64),
      promptSha256: "c".repeat(64),
      captionSha256: "d".repeat(64),
      referenceSha256s: [],
      openAiRequestId: null,
      model: "gpt-image-2.6-sunburst",
      outcome: {
        kind: "done",
        pictureSha256: "e".repeat(64),
        costUsCents: 10,
        costFrom: "estimate",
        tokens: null,
      },
    };
    expect(parseResultRecord(validRes)).toBeDefined();
    expect(parseResultRecord({ ...validRes, extra: 1 })).toBeUndefined();
    expect(
      parseResultRecord({
        ...validRes,
        outcome: { ...validRes.outcome, extra: 1 },
      }),
    ).toBeUndefined();

    const h = setupStudio();
    try {
      const tamperReq = makeRequest("run-tamper-001");
      const doneAns = await h.studio.draw(
        tamperReq,
        yesForRequest(tamperReq),
        never,
      );
      expect(doneAns.kind).toBe("done");

      const runFolder = join(h.picturesFolder, "run-tamper-001");
      const origText = readFileSync(join(runFolder, "result.json"), "utf8");
      const origResult = parseResultRecord(JSON.parse(origText));
      if (origResult === undefined) throw new Error("Expected valid result.");

      writeRunBytes(
        runFolder,
        "result.json",
        new TextEncoder().encode(
          origText.replace("run-tamper-001", "run-other-999"),
        ),
      );
      const wrongRunLook = await h.studio.look(makeRunKey("run-tamper-001"));
      expect(wrongRunLook.kind).toBe("in-doubt");

      writeRunBytes(
        runFolder,
        "result.json",
        new TextEncoder().encode(origText),
      );
      const differentValidPng = createPictureBytes({
        width: 16,
        height: 12,
        colorType: 6,
        bitDepth: 8,
        interlace: 0,
        seed: 999,
      });
      writeRunBytes(runFolder, "picture.png", differentValidPng);
      const mismatchLook = await h.studio.look(makeRunKey("run-tamper-001"));
      expect(mismatchLook.kind).toBe("in-doubt");
      if (mismatchLook.kind === "in-doubt")
        expect(mismatchLook.message).toContain(runFolder);

      const openFolder = join(h.picturesFolder, "run-open-001");
      mkdirSync(openFolder, { mode: 0o755, recursive: true });
      chmodSync(openFolder, 0o755);
      const openLook = await h.studio.look(makeRunKey("run-open-001"));
      expect(openLook.kind).toBe("in-doubt");
    } finally {
      h.cleanup();
    }
  });
});
