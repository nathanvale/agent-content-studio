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
