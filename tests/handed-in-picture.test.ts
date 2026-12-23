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
  const grayIhdr = (
    width = 1,
    height = 1,
    bitDepth = 8,
    colorType = 0,
    compression = 0,
    filter = 0,
    interlace = 0,
  ) => {
    const ihdr = new Uint8Array(13);
    const view = new DataView(ihdr.buffer);
    view.setUint32(0, width, false);
    view.setUint32(4, height, false);
    ihdr[8] = bitDepth;
    ihdr[9] = colorType;
    ihdr[10] = compression;
    ihdr[11] = filter;
    ihdr[12] = interlace;
    return ihdr;
  };
  const grayIdat = new Uint8Array(deflateSync(new Uint8Array([0, 128])));
  const validGray = new Uint8Array([
    ...pictureSignature,
    ...pictureChunk("IHDR", grayIhdr()),
    ...pictureChunk("IDAT", grayIdat),
    ...pictureChunk("IEND", new Uint8Array(0)),
  ]);

  test("refuses non-PNG signature, truncated chunk, bad length, invalid chunk type and bad CRC with exact causes", () => {
    expect(parsePictureBytes(encode("not a png"))).toMatchObject({
      ok: false,
      cause: "The file does not have the PNG signature",
    });

    expect(parsePictureBytes(validGray.subarray(0, 8 + 5))).toMatchObject({
      ok: false,
      cause: "The PNG ends in the middle of a chunk",
    });

    expect(parsePictureBytes(validGray.subarray(0, 8 + 15))).toMatchObject({
      ok: false,
      cause: "A PNG chunk length runs past the end of the file",
    });

    const badType = new Uint8Array([
      ...pictureSignature,
      ...pictureChunk("IHDR", grayIhdr()),
      ...pictureChunk("1EXt", encode("a\0b")),
      ...pictureChunk("IDAT", grayIdat),
      ...pictureChunk("IEND", new Uint8Array(0)),
    ]);
    expect(parsePictureBytes(badType)).toMatchObject({
      ok: false,
      cause: "A PNG chunk has an invalid type",
    });

    const badCrc = new Uint8Array(validGray);
    badCrc[32] = (badCrc[32] ?? 0) ^ 0xff;
    expect(parsePictureBytes(badCrc)).toMatchObject({
      ok: false,
      cause: "A PNG chunk failed its CRC check",
    });
  });

  test("refuses bad IHDR placement, size, dimensions, color/bit-depth pair, header method and duplicate IHDR", () => {
    const notIhdrFirst = new Uint8Array([
      ...pictureSignature,
      ...pictureChunk("tEXt", encode("a\0b")),
      ...pictureChunk("IHDR", grayIhdr()),
      ...pictureChunk("IDAT", grayIdat),
      ...pictureChunk("IEND", new Uint8Array(0)),
    ]);
    expect(parsePictureBytes(notIhdrFirst)).toMatchObject({
      ok: false,
      cause: "The PNG does not start with IHDR",
    });

    const wrongIhdrSize = new Uint8Array([
      ...pictureSignature,
      ...pictureChunk("IHDR", new Uint8Array(12)),
      ...pictureChunk("IDAT", grayIdat),
      ...pictureChunk("IEND", new Uint8Array(0)),
    ]);
    expect(parsePictureBytes(wrongIhdrSize)).toMatchObject({
      ok: false,
      cause: "The PNG header chunk is the wrong size",
    });

    const badSide = createPictureBytes({
      width: 8193,
      height: 1,
      colorType: 0,
      bitDepth: 8,
      interlace: 0,
    });
    expect(parsePictureBytes(badSide)).toMatchObject({
      ok: false,
      cause: "The PNG dimensions are outside 1 to 8192 pixels",
    });

    const zeroSide = new Uint8Array([
      ...pictureSignature,
      ...pictureChunk("IHDR", grayIhdr(0, 1)),
      ...pictureChunk("IDAT", new Uint8Array(deflateSync(new Uint8Array(0)))),
      ...pictureChunk("IEND", new Uint8Array(0)),
    ]);
    expect(parsePictureBytes(zeroSide)).toMatchObject({
      ok: false,
      cause: "The PNG dimensions are outside 1 to 8192 pixels",
    });

    const withBadPair = new Uint8Array([
      ...pictureSignature,
      ...pictureChunk("IHDR", grayIhdr(1, 1, 4, 6)),
      ...pictureChunk("IDAT", grayIdat),
      ...pictureChunk("IEND", new Uint8Array(0)),
    ]);
    expect(parsePictureBytes(withBadPair)).toMatchObject({
      ok: false,
      cause: "The PNG color type and bit depth are not legal together",
    });

    for (const badMethod of [
      grayIhdr(1, 1, 8, 0, 1, 0, 0),
      grayIhdr(1, 1, 8, 0, 0, 1, 0),
      grayIhdr(1, 1, 8, 0, 0, 0, 2),
    ]) {
      const png = new Uint8Array([
        ...pictureSignature,
        ...pictureChunk("IHDR", badMethod),
        ...pictureChunk("IDAT", grayIdat),
        ...pictureChunk("IEND", new Uint8Array(0)),
      ]);
      expect(parsePictureBytes(png)).toMatchObject({
        ok: false,
        cause: "The PNG header uses an unsupported method",
      });
    }

    const duplicateIhdr = new Uint8Array([
      ...pictureSignature,
      ...pictureChunk("IHDR", grayIhdr()),
      ...pictureChunk("IHDR", grayIhdr()),
      ...pictureChunk("IDAT", grayIdat),
      ...pictureChunk("IEND", new Uint8Array(0)),
    ]);
    expect(parsePictureBytes(duplicateIhdr)).toMatchObject({
      ok: false,
      cause: "The PNG has more than one IHDR chunk",
    });
  });

  test("refuses invalid PLTE/tRNS, missing PLTE/IDAT/IEND, non-empty IEND, non-consecutive IDAT, wrong inflated length and bad filter byte", () => {
    const invalidPlte = new Uint8Array([
      ...pictureSignature,
      ...pictureChunk("IHDR", grayIhdr()),
      ...pictureChunk("PLTE", new Uint8Array([1, 2, 3])),
      ...pictureChunk("IDAT", grayIdat),
      ...pictureChunk("IEND", new Uint8Array(0)),
    ]);
    expect(parsePictureBytes(invalidPlte)).toMatchObject({
      ok: false,
      cause: "The PNG palette chunk is invalid",
    });

    const invalidTrns = new Uint8Array([
      ...pictureSignature,
      ...pictureChunk("IHDR", grayIhdr(1, 1, 8, 6)),
      ...pictureChunk("tRNS", new Uint8Array([0])),
      ...pictureChunk(
        "IDAT",
        new Uint8Array(deflateSync(new Uint8Array([0, 1, 2, 3, 4]))),
      ),
      ...pictureChunk("IEND", new Uint8Array(0)),
    ]);
    expect(parsePictureBytes(invalidTrns)).toMatchObject({
      ok: false,
      cause: "The PNG transparency chunk is invalid",
    });

    const noPlte = new Uint8Array([
      ...pictureSignature,
      ...pictureChunk("IHDR", grayIhdr(1, 1, 8, 3)),
      ...pictureChunk("IDAT", grayIdat),
      ...pictureChunk("IEND", new Uint8Array(0)),
    ]);
    expect(parsePictureBytes(noPlte)).toMatchObject({
      ok: false,
      cause: "An indexed PNG must include a PLTE chunk",
    });

    const noIdat = new Uint8Array([
      ...pictureSignature,
      ...pictureChunk("IHDR", grayIhdr()),
      ...pictureChunk("IEND", new Uint8Array(0)),
    ]);
    expect(parsePictureBytes(noIdat)).toMatchObject({
      ok: false,
      cause: "The PNG has no IDAT image data",
    });

    const missingIend = new Uint8Array([
      ...pictureSignature,
      ...pictureChunk("IHDR", grayIhdr()),
      ...pictureChunk("IDAT", grayIdat),
    ]);
    expect(parsePictureBytes(missingIend)).toMatchObject({
      ok: false,
      cause: "The PNG is missing its IEND chunk",
    });

    const nonEmptyIend = new Uint8Array([
      ...pictureSignature,
      ...pictureChunk("IHDR", grayIhdr()),
      ...pictureChunk("IDAT", grayIdat),
      ...pictureChunk("IEND", new Uint8Array([1])),
    ]);
    expect(parsePictureBytes(nonEmptyIend)).toMatchObject({
      ok: false,
      cause: "The PNG IEND chunk is not empty",
    });

    const nonConsecutive = new Uint8Array([
      ...pictureSignature,
      ...pictureChunk("IHDR", grayIhdr()),
      ...pictureChunk("IDAT", grayIdat.subarray(0, 4)),
      ...pictureChunk("tEXt", encode("a\0b")),
      ...pictureChunk("IDAT", grayIdat.subarray(4)),
      ...pictureChunk("IEND", new Uint8Array(0)),
    ]);
    expect(parsePictureBytes(nonConsecutive)).toMatchObject({
      ok: false,
      cause: "The PNG IDAT chunks are not consecutive",
    });

    const tooShort = new Uint8Array([
      ...pictureSignature,
      ...pictureChunk("IHDR", grayIhdr()),
      ...pictureChunk("IDAT", new Uint8Array(deflateSync(new Uint8Array([0])))),
      ...pictureChunk("IEND", new Uint8Array(0)),
    ]);
    expect(parsePictureBytes(tooShort)).toMatchObject({
      ok: false,
      cause: "The PNG pixel data does not match the dimensions in IHDR",
    });

    const tooLong = new Uint8Array([
      ...pictureSignature,
      ...pictureChunk("IHDR", grayIhdr()),
      ...pictureChunk(
        "IDAT",
        new Uint8Array(deflateSync(new Uint8Array([0, 1, 2]))),
      ),
      ...pictureChunk("IEND", new Uint8Array(0)),
    ]);
    const tooLongResult = parsePictureBytes(tooLong);
    expect(tooLongResult.ok).toBe(false);
    if (!tooLongResult.ok)
      expect(tooLongResult.cause).toMatch(
        /^The PNG pixel data could not be inflated within its header size \(/,
      );

    const badFilter = new Uint8Array([
      ...pictureSignature,
      ...pictureChunk("IHDR", grayIhdr()),
      ...pictureChunk(
        "IDAT",
        new Uint8Array(deflateSync(new Uint8Array([5, 0]))),
      ),
      ...pictureChunk("IEND", new Uint8Array(0)),
    ]);
    expect(parsePictureBytes(badFilter)).toMatchObject({
      ok: false,
      cause: "A PNG scanline has an invalid filter byte",
    });
  });

  test("refuses files over 20 MiB", () => {
    const over = new Uint8Array(pictureByteLimit + 1);
    over.set(validGray, 0);
    expect(parsePictureBytes(over)).toMatchObject({
      ok: false,
      cause: "The PNG file is larger than 20 MiB",
    });
  });
});
