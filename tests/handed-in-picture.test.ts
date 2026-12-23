import { describe, expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import {
  parsePictureBytes,
  pictureByteLimit,
} from "../src/handed-in/picture-bytes.ts";
import {
  createPictureBytes,
  decodePictureBytes,
  pictureChunk,
  pictureSignature,
} from "./support/picture-bytes.ts";
import type {
  PictureBitDepth,
  PictureColorType,
} from "./support/picture-bytes.ts";

const encode = (text: string) => new TextEncoder().encode(text);

describe("parsePictureBytes keeps pixels and strips hidden details", () => {
  test("planted location in eXIf, tEXt, zTXt, iTXt, unknown chunk, after zlib and after IEND is stripped while pixels stay equal", () => {
    const planted = "made-up-crab-cove-33.8688S";
    const original = createPictureBytes({
      width: 11,
      height: 7,
      colorType: 6,
      bitDepth: 8,
      interlace: 0,
      includeGamma: true,
      includeSrgb: true,
      includeChrm: true,
      extraChunks: [
        { type: "eXIf", data: encode(`Exif\0\0${planted}-exif`) },
        { type: "tEXt", data: encode(`Location\0${planted}-text`) },
        {
          type: "zTXt",
          data: new Uint8Array([
            ...encode("Location\0"),
            0,
            ...deflateSync(encode(`${planted}-ztxt`)),
          ]),
        },
        {
          type: "iTXt",
          data: encode(`Location\0\0\0\0\0${planted}-itxt`),
        },
        { type: "caBX", data: encode(`${planted}-c2pa`) },
        { type: "iCCP", data: encode(`profile\0\0${planted}-iccp`) },
        { type: "acTL", data: new Uint8Array(8) },
      ],
      afterZlib: encode(`${planted}-after-zlib`),
      afterIend: encode(`${planted}-after-iend`),
    });
    const cleaned = parsePictureBytes(original);
    if (!cleaned.ok)
      throw new Error(
        `Expected valid PNG: ${cleaned.cause}. ${cleaned.repair}`,
      );
    const latin1 = Buffer.from(cleaned.value).toString("latin1");
    expect(latin1).not.toContain(planted);
    const beforeDecoded = decodePictureBytes(original);
    const afterDecoded = decodePictureBytes(cleaned.value);
    expect(afterDecoded.scanlines).toEqual(beforeDecoded.scanlines);
    expect(afterDecoded.chunks).toEqual([
      "IHDR",
      "gAMA",
      "cHRM",
      "sRGB",
      "IDAT",
      "IEND",
    ]);
    const again = parsePictureBytes(cleaned.value);
    expect(again).toEqual({ ok: true, value: cleaned.value });
  });

  test("drops PLTE on color types 2 and 6 and zeroes unused PLTE and tRNS entries on color type 3", () => {
    const planted = "made-up-pelican-bay-33.86S";
    const plantedBytes = encode(planted);
    const paddedLength = Math.ceil(plantedBytes.length / 3) * 3;
    const plantedPalette = new Uint8Array(paddedLength);
    plantedPalette.set(plantedBytes, 0);

    for (const colorType of [2, 6] as const) {
      const original = createPictureBytes({
        width: 5,
        height: 4,
        colorType,
        bitDepth: 8,
        interlace: 0,
        extraChunks: [{ type: "PLTE", data: plantedPalette }],
      });
      const cleaned = parsePictureBytes(original);
      if (!cleaned.ok)
        throw new Error(
          `Expected valid PNG for ct=${colorType}: ${cleaned.cause}`,
        );
      expect(Buffer.from(cleaned.value).toString("latin1")).not.toContain(
        planted,
      );
      const after = decodePictureBytes(cleaned.value);
      expect(after.chunks).not.toContain("PLTE");
      expect(after.scanlines).toEqual(decodePictureBytes(original).scanlines);
    }

    const ihdrIndexed = new Uint8Array(13);
    const view = new DataView(ihdrIndexed.buffer);
    view.setUint32(0, 4, false);
    view.setUint32(4, 5, false);
    ihdrIndexed[8] = 8;
    ihdrIndexed[9] = 3;

    const palette = new Uint8Array(30 * 3);
    palette.set([10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120], 0);
    palette.set(encode(`${planted}-plte`), 12);

    const trns = new Uint8Array(30);
    trns.set([255, 200, 150, 100], 0);
    trns.set(encode(planted.slice(0, 26)), 4);

    const scanlines = new Uint8Array([
      0, 0, 1, 2, 3, 1, 0, 1, 1, 1, 2, 0, 0, 0, 0, 3, 0, 1, 1, 1, 4, 0, 0, 0, 0,
    ]);
    const indexedOriginal = new Uint8Array([
      ...pictureSignature,
      ...pictureChunk("IHDR", ihdrIndexed),
      ...pictureChunk("PLTE", palette),
      ...pictureChunk("tRNS", trns),
      ...pictureChunk("IDAT", new Uint8Array(deflateSync(scanlines))),
      ...pictureChunk("IEND", new Uint8Array(0)),
    ]);
    const indexedCleaned = parsePictureBytes(indexedOriginal);
    if (!indexedCleaned.ok)
      throw new Error(`Expected valid indexed PNG: ${indexedCleaned.cause}`);
    expect(Buffer.from(indexedCleaned.value).toString("latin1")).not.toContain(
      planted,
    );
    const indexedAfter = decodePictureBytes(indexedCleaned.value);
    expect(indexedAfter.scanlines).toEqual(scanlines);
    const cleanedPlte = indexedAfter.chunkData.get("PLTE");
    const cleanedTrns = indexedAfter.chunkData.get("tRNS");
    const expectedPlte = new Uint8Array(30 * 3);
    expectedPlte.set([10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120], 0);
    const expectedTrns = new Uint8Array(30);
    expectedTrns.set([255, 200, 150, 100], 0);
    expect(cleanedPlte).toEqual(expectedPlte);
    expect(cleanedTrns).toEqual(expectedTrns);
  });

  test("generated matrix over legal color types, bit depths and interlacing preserves pixels and idempotence", () => {
    const matrix: readonly (readonly [
      PictureColorType,
      readonly PictureBitDepth[],
    ])[] = [
      [0, [1, 2, 4, 8, 16]],
      [2, [8, 16]],
      [3, [1, 2, 4, 8]],
      [4, [8, 16]],
      [6, [8, 16]],
    ];
    const interlaces: readonly (0 | 1)[] = [0, 1];
    let cases = 0;
    for (const [colorType, depths] of matrix) {
      for (const bitDepth of depths) {
        for (const interlace of interlaces) {
          const width = 1 + ((cases * 3) % 19);
          const height = 1 + ((cases * 5) % 17);
          const original = createPictureBytes({
            width,
            height,
            colorType,
            bitDepth,
            interlace,
            seed: cases + 1,
            includeTrns: colorType === 0 || colorType === 2 || colorType === 3,
          });
          const cleaned = parsePictureBytes(original);
          if (!cleaned.ok)
            throw new Error(
              `Case ct=${colorType} bd=${bitDepth} il=${interlace} failed: ${cleaned.cause}`,
            );
          expect(decodePictureBytes(cleaned.value).scanlines).toEqual(
            decodePictureBytes(original).scanlines,
          );
          expect(parsePictureBytes(cleaned.value)).toEqual(cleaned);
          cases += 1;
        }
      }
    }
    expect(cases).toBe(30);
  });

  test("generated random truncations of valid PNGs are all refused", () => {
    const valid = createPictureBytes({
      width: 9,
      height: 9,
      colorType: 6,
      bitDepth: 8,
      interlace: 1,
      seed: 42,
    });
    let state = 987654321;
    const cutPoints = new Set<number>([0, 1, 7, 8, 20, valid.length - 1]);
    while (cutPoints.size < 40) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      cutPoints.add(state % valid.length);
    }
    for (const cut of cutPoints) {
      const result = parsePictureBytes(valid.subarray(0, cut));
      expect(result.ok).toBe(false);
    }
  });
});

describe("parsePictureBytes refuses invalid PNGs one guard at a time", () => {
  test("refuses non-PNG bytes and bad CRC", () => {
    expect(parsePictureBytes(encode("not a png"))).toMatchObject({ ok: false });
    const valid = createPictureBytes({
      width: 2,
      height: 2,
      colorType: 2,
      bitDepth: 8,
      interlace: 0,
    });
    const badCrc = new Uint8Array(valid);
    badCrc[32] = (badCrc[32] ?? 0) ^ 0xff;
    expect(parsePictureBytes(badCrc)).toMatchObject({ ok: false });
  });

  test("refuses sides outside 1..8192 and illegal color/bit-depth pairs", () => {
    const badSide = createPictureBytes({
      width: 8193,
      height: 1,
      colorType: 0,
      bitDepth: 8,
      interlace: 0,
    });
    expect(parsePictureBytes(badSide)).toMatchObject({ ok: false });

    const zeroSide = createPictureBytes({
      width: 1,
      height: 1,
      colorType: 0,
      bitDepth: 8,
      interlace: 0,
    });
    const ihdrZero = new Uint8Array(13);
    ihdrZero[3] = 0;
    ihdrZero[7] = 1;
    ihdrZero[8] = 8;
    const withZero = new Uint8Array([
      ...pictureSignature,
      ...pictureChunk("IHDR", ihdrZero),
      ...zeroSide.subarray(8 + 25),
    ]);
    expect(parsePictureBytes(withZero)).toMatchObject({ ok: false });

    const badPairIhdr = new Uint8Array(13);
    badPairIhdr[3] = 1;
    badPairIhdr[7] = 1;
    badPairIhdr[8] = 4;
    badPairIhdr[9] = 6;
    const withBadPair = new Uint8Array([
      ...pictureSignature,
      ...pictureChunk("IHDR", badPairIhdr),
      ...pictureChunk(
        "IDAT",
        new Uint8Array(deflateSync(new Uint8Array([0, 0]))),
      ),
      ...pictureChunk("IEND", new Uint8Array(0)),
    ]);
    expect(parsePictureBytes(withBadPair)).toMatchObject({ ok: false });
  });

  test("refuses indexed PNG without PLTE, non-consecutive IDAT, wrong inflated length and bad filter byte", () => {
    const ihdrIndexed = new Uint8Array(13);
    ihdrIndexed[3] = 1;
    ihdrIndexed[7] = 1;
    ihdrIndexed[8] = 8;
    ihdrIndexed[9] = 3;
    const noPlte = new Uint8Array([
      ...pictureSignature,
      ...pictureChunk("IHDR", ihdrIndexed),
      ...pictureChunk(
        "IDAT",
        new Uint8Array(deflateSync(new Uint8Array([0, 0]))),
      ),
      ...pictureChunk("IEND", new Uint8Array(0)),
    ]);
    expect(parsePictureBytes(noPlte)).toMatchObject({ ok: false });

    const ihdrGray = new Uint8Array(13);
    ihdrGray[3] = 1;
    ihdrGray[7] = 1;
    ihdrGray[8] = 8;
    ihdrGray[9] = 0;
    const compressed = new Uint8Array(deflateSync(new Uint8Array([0, 128])));
    const nonConsecutive = new Uint8Array([
      ...pictureSignature,
      ...pictureChunk("IHDR", ihdrGray),
      ...pictureChunk("IDAT", compressed.subarray(0, 4)),
      ...pictureChunk("tEXt", encode("a\0b")),
      ...pictureChunk("IDAT", compressed.subarray(4)),
      ...pictureChunk("IEND", new Uint8Array(0)),
    ]);
    expect(parsePictureBytes(nonConsecutive)).toMatchObject({ ok: false });

    const tooShort = new Uint8Array([
      ...pictureSignature,
      ...pictureChunk("IHDR", ihdrGray),
      ...pictureChunk("IDAT", new Uint8Array(deflateSync(new Uint8Array([0])))),
      ...pictureChunk("IEND", new Uint8Array(0)),
    ]);
    expect(parsePictureBytes(tooShort)).toMatchObject({ ok: false });

    const tooLong = new Uint8Array([
      ...pictureSignature,
      ...pictureChunk("IHDR", ihdrGray),
      ...pictureChunk(
        "IDAT",
        new Uint8Array(deflateSync(new Uint8Array([0, 1, 2]))),
      ),
      ...pictureChunk("IEND", new Uint8Array(0)),
    ]);
    expect(parsePictureBytes(tooLong)).toMatchObject({ ok: false });

    const badFilter = new Uint8Array([
      ...pictureSignature,
      ...pictureChunk("IHDR", ihdrGray),
      ...pictureChunk(
        "IDAT",
        new Uint8Array(deflateSync(new Uint8Array([5, 0]))),
      ),
      ...pictureChunk("IEND", new Uint8Array(0)),
    ]);
    expect(parsePictureBytes(badFilter)).toMatchObject({ ok: false });
  });

  test("refuses files over 20 MiB", () => {
    const over = new Uint8Array(pictureByteLimit + 1);
    over.set(pictureSignature, 0);
    expect(parsePictureBytes(over)).toMatchObject({ ok: false });
  });
});
