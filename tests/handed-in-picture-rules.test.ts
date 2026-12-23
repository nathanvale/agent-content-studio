import { describe, expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { parsePictureBytes } from "../src/handed-in/picture-bytes.ts";
import {
  decodePictureBytes,
  pictureChunk,
  pictureSignature,
} from "./support/picture-bytes.ts";

function makeIhdr(
  width: number,
  height: number,
  bitDepth: number,
  colorType: number,
  interlace: 0 | 1 = 0,
): Uint8Array {
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, width, false);
  view.setUint32(4, height, false);
  ihdr[8] = bitDepth;
  ihdr[9] = colorType;
  ihdr[12] = interlace;
  return ihdr;
}

describe("parsePictureBytes refuses unknown critical chunks", () => {
  const grayIdat = new Uint8Array(deflateSync(new Uint8Array([0, 128])));

  test("refuses unknown critical chunks wherever they sit before IEND, while stripping unknown ancillary chunks", () => {
    const indexedIhdr = makeIhdr(1, 1, 8, 3);
    const plte = new Uint8Array([10, 20, 30]);
    const indexedIdat = new Uint8Array(deflateSync(new Uint8Array([0, 0])));
    const unknownCritical = pictureChunk("CgBI", new Uint8Array([1, 2, 3, 4]));

    const placements: readonly (readonly [string, Uint8Array])[] = [
      [
        "before PLTE",
        new Uint8Array([
          ...pictureSignature,
          ...pictureChunk("IHDR", indexedIhdr),
          ...unknownCritical,
          ...pictureChunk("PLTE", plte),
          ...pictureChunk("IDAT", indexedIdat),
          ...pictureChunk("IEND", new Uint8Array(0)),
        ]),
      ],
      [
        "between PLTE and IDAT",
        new Uint8Array([
          ...pictureSignature,
          ...pictureChunk("IHDR", indexedIhdr),
          ...pictureChunk("PLTE", plte),
          ...unknownCritical,
          ...pictureChunk("IDAT", indexedIdat),
          ...pictureChunk("IEND", new Uint8Array(0)),
        ]),
      ],
      [
        "between IDAT chunks",
        new Uint8Array([
          ...pictureSignature,
          ...pictureChunk("IHDR", indexedIhdr),
          ...pictureChunk("PLTE", plte),
          ...pictureChunk("IDAT", indexedIdat.subarray(0, 4)),
          ...unknownCritical,
          ...pictureChunk("IDAT", indexedIdat.subarray(4)),
          ...pictureChunk("IEND", new Uint8Array(0)),
        ]),
      ],
      [
        "after IDAT before IEND",
        new Uint8Array([
          ...pictureSignature,
          ...pictureChunk("IHDR", indexedIhdr),
          ...pictureChunk("PLTE", plte),
          ...pictureChunk("IDAT", indexedIdat),
          ...unknownCritical,
          ...pictureChunk("IEND", new Uint8Array(0)),
        ]),
      ],
    ];

    for (const [place, png] of placements) {
      expect(parsePictureBytes(png), place).toMatchObject({
        ok: false,
        cause: "The PNG has an unknown critical chunk (CgBI)",
      });
    }

    const criticalTypes = [
      ...Array.from(
        { length: 26 },
        (_, i) => `${String.fromCharCode(65 + i)}zzz`,
      ),
      "Ihdr",
      "Plte",
      "Idat",
      "Iend",
    ];
    for (const type of criticalTypes) {
      const png = new Uint8Array([
        ...pictureSignature,
        ...pictureChunk("IHDR", makeIhdr(1, 1, 8, 0)),
        ...pictureChunk(type, new Uint8Array([0])),
        ...pictureChunk("IDAT", grayIdat),
        ...pictureChunk("IEND", new Uint8Array(0)),
      ]);
      expect(parsePictureBytes(png), type).toMatchObject({
        ok: false,
        cause: `The PNG has an unknown critical chunk (${type})`,
      });
    }

    const ancillaryTypes = [
      ...Array.from(
        { length: 26 },
        (_, i) => `${String.fromCharCode(97 + i)}zzz`,
      ),
      "cgBI",
      "ihdr",
      "plte",
      "idat",
      "iend",
    ];
    for (const type of ancillaryTypes) {
      const png = new Uint8Array([
        ...pictureSignature,
        ...pictureChunk("IHDR", makeIhdr(1, 1, 8, 0)),
        ...pictureChunk(type, new Uint8Array([0])),
        ...pictureChunk("IDAT", grayIdat),
        ...pictureChunk("IEND", new Uint8Array(0)),
      ]);
      const cleaned = parsePictureBytes(png);
      expect(cleaned.ok, type).toBe(true);
      if (cleaned.ok)
        expect(decodePictureBytes(cleaned.value).chunks, type).toEqual([
          "IHDR",
          "IDAT",
          "IEND",
        ]);
    }
  });
});

function indexedPng(
  width: number,
  height: number,
  bitDepth: 1 | 2 | 4 | 8,
  paletteEntries: number,
  scanlines: Uint8Array,
  interlace: 0 | 1 = 0,
): Uint8Array {
  const plte = new Uint8Array(paletteEntries * 3);
  for (let i = 0; i < plte.length; i += 1) plte[i] = (i * 29) & 0xff;
  return new Uint8Array([
    ...pictureSignature,
    ...pictureChunk("IHDR", makeIhdr(width, height, bitDepth, 3, interlace)),
    ...pictureChunk("PLTE", plte),
    ...pictureChunk("IDAT", new Uint8Array(deflateSync(scanlines))),
    ...pictureChunk("IEND", new Uint8Array(0)),
  ]);
}

describe("parsePictureBytes refuses indexed pixels past the end of PLTE", () => {
  const outOfRangeCause =
    "An indexed PNG pixel points past the end of its PLTE palette";

  test.each<{
    readonly label: string;
    readonly width: number;
    readonly height: number;
    readonly bitDepth: 1 | 2 | 4 | 8;
    readonly paletteEntries: number;
    readonly validScanlines: Uint8Array;
    readonly invalidScanlines: Uint8Array;
  }>([
    {
      label: "bit depth 1 with short palette and non-zero padding bits",
      width: 3,
      height: 1,
      bitDepth: 1,
      paletteEntries: 1,
      validScanlines: new Uint8Array([0, 0b0001_1111]),
      invalidScanlines: new Uint8Array([0, 0b0010_0000]),
    },
    {
      label: "bit depth 2 with short palette and non-zero padding bits",
      width: 3,
      height: 1,
      bitDepth: 2,
      paletteEntries: 2,
      validScanlines: new Uint8Array([0, 0b0001_0011]),
      invalidScanlines: new Uint8Array([0, 0b0001_1000]),
    },
    {
      label: "bit depth 4 with short palette and non-zero padding bits",
      width: 1,
      height: 1,
      bitDepth: 4,
      paletteEntries: 5,
      validScanlines: new Uint8Array([0, 0x4f]),
      invalidScanlines: new Uint8Array([0, 0x50]),
    },
    {
      label: "bit depth 8 with short palette and unfiltered out-of-range pixel",
      width: 3,
      height: 1,
      bitDepth: 8,
      paletteEntries: 4,
      validScanlines: new Uint8Array([1, 0, 1, 2]),
      invalidScanlines: new Uint8Array([0, 0, 3, 4]),
    },
    {
      label: "bit depth 8 with Sub-filtered out-of-range pixel",
      width: 3,
      height: 1,
      bitDepth: 8,
      paletteEntries: 4,
      validScanlines: new Uint8Array([1, 1, 1, 1]),
      invalidScanlines: new Uint8Array([1, 2, 2, 0]),
    },
  ])(
    "$label",
    ({
      width,
      height,
      bitDepth,
      paletteEntries,
      validScanlines,
      invalidScanlines,
    }) => {
      const valid = indexedPng(
        width,
        height,
        bitDepth,
        paletteEntries,
        validScanlines,
      );
      expect(parsePictureBytes(valid).ok).toBe(true);

      const invalid = indexedPng(
        width,
        height,
        bitDepth,
        paletteEntries,
        invalidScanlines,
      );
      expect(parsePictureBytes(invalid)).toMatchObject({
        ok: false,
        cause: outOfRangeCause,
      });
    },
  );

  test("interlaced indexed PNG accepts in-range pixels with non-zero padding bits and refuses out-of-range pixels in a later pass", () => {
    const validInterlaced = new Uint8Array([
      0, 0x1f, 0, 0x0f, 0, 0x10, 0, 0x0f, 0, 0x1f, 0, 0x01, 0x0f, 0, 0x10, 0,
      0x01, 0, 0x11, 0, 0x01, 0x10, 0x1f, 0, 0x10, 0x01, 0x0f,
    ]);
    const validPng = indexedPng(5, 5, 4, 2, validInterlaced, 1);
    expect(parsePictureBytes(validPng).ok).toBe(true);

    const invalidInterlaced = new Uint8Array(validInterlaced);
    invalidInterlaced[invalidInterlaced.length - 1] = 0x20;
    const invalidPng = indexedPng(5, 5, 4, 2, invalidInterlaced, 1);
    expect(parsePictureBytes(invalidPng)).toMatchObject({
      ok: false,
      cause: outOfRangeCause,
    });
  });
});
