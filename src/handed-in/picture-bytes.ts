import { crc32, deflateSync, inflateSync } from "node:zlib";
import type { Parsed, Refused } from "../settings/rules.ts";
import { pictureBytesFor } from "./picture-rules.ts";
import type { PictureShape } from "./picture-rules.ts";

export const pictureByteLimit = 20 * 1024 * 1024;
const maxSide = 8192;
const maxChunkLength = 0x7fffffff;

const pngSignature = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

const adam7Passes: readonly (readonly [number, number, number, number])[] = [
  [0, 8, 0, 8],
  [4, 8, 0, 8],
  [0, 4, 4, 8],
  [2, 4, 0, 4],
  [0, 2, 2, 4],
  [1, 2, 0, 2],
  [0, 1, 1, 2],
];

type Ihdr = {
  readonly width: number;
  readonly height: number;
  readonly bitDepth: number;
  readonly colorType: number;
  readonly interlace: 0 | 1;
  readonly channels: number;
  readonly raw: Uint8Array;
};

type PassShape = PictureShape;

type CollectedPng = {
  readonly ihdr: Ihdr;
  readonly plte: Uint8Array | null;
  readonly trns: Uint8Array | null;
  readonly gama: Uint8Array | null;
  readonly chrm: Uint8Array | null;
  readonly srgb: Uint8Array | null;
  readonly idats: readonly Uint8Array[];
};

const repairText =
  "Save a real PNG picture of at most 20 MiB and 8192 pixels on each side, then run the same meme make command again.";

function refuse(cause: string): Refused {
  return { ok: false, cause, repair: repairText };
}

function readUint32(bytes: Uint8Array, offset: number): number {
  return new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(
    0,
    false,
  );
}

function writeUint32(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, value >>> 0, false);
  return out;
}

function hasSignature(bytes: Uint8Array): boolean {
  if (bytes.length < pngSignature.length) return false;
  for (let index = 0; index < pngSignature.length; index += 1)
    if (bytes[index] !== pngSignature[index]) return false;
  return true;
}

function isChunkType(bytes: Uint8Array, offset: number): boolean {
  for (let index = 0; index < 4; index += 1) {
    const code = bytes[offset + index] ?? 0;
    const upper = code >= 65 && code <= 90;
    const lower = code >= 97 && code <= 122;
    if (!upper && !lower) return false;
  }
  return true;
}

const colorRules: Readonly<
  Record<
    number,
    { readonly channels: number; readonly depths: readonly number[] }
  >
> = {
  0: { channels: 1, depths: [1, 2, 4, 8, 16] },
  2: { channels: 3, depths: [8, 16] },
  3: { channels: 1, depths: [1, 2, 4, 8] },
  4: { channels: 2, depths: [8, 16] },
  6: { channels: 4, depths: [8, 16] },
};

function channelsFor(colorType: number, bitDepth: number): number | undefined {
  const rule = colorRules[colorType];
  return rule !== undefined && rule.depths.includes(bitDepth)
    ? rule.channels
    : undefined;
}

function parseIhdr(data: Uint8Array): Parsed<Ihdr> {
  if (data.length !== 13)
    return refuse("The PNG header chunk is the wrong size");
  const width = readUint32(data, 0);
  const height = readUint32(data, 4);
  if (width < 1 || width > maxSide || height < 1 || height > maxSide)
    return refuse("The PNG dimensions are outside 1 to 8192 pixels");
  const bitDepth = data[8] ?? 0;
  const colorType = data[9] ?? 0;
  const compression = data[10] ?? 0;
  const filter = data[11] ?? 0;
  const interlace = data[12] ?? 0;
  const channels = channelsFor(colorType, bitDepth);
  if (channels === undefined)
    return refuse("The PNG color type and bit depth are not legal together");
  if (compression !== 0 || filter !== 0 || (interlace !== 0 && interlace !== 1))
    return refuse("The PNG header uses an unsupported method");
  return {
    ok: true,
    value: {
      width,
      height,
      bitDepth,
      colorType,
      interlace,
      channels,
      raw: data,
    },
  };
}

function validPlte(ihdr: Ihdr, data: Uint8Array): boolean {
  if (ihdr.colorType === 0 || ihdr.colorType === 4) return false;
  if (data.length < 3 || data.length > 768 || data.length % 3 !== 0)
    return false;
  if (ihdr.colorType === 3 && data.length / 3 > 1 << ihdr.bitDepth)
    return false;
  return true;
}

function validTrns(
  ihdr: Ihdr,
  plte: Uint8Array | null,
  data: Uint8Array,
): boolean {
  switch (ihdr.colorType) {
    case 0:
      return data.length === 2;
    case 2:
      return data.length === 6;
    case 3:
      return (
        plte !== null && data.length >= 1 && data.length <= plte.length / 3
      );
    default:
      return false;
  }
}

type ChunkState = {
  ihdr: Ihdr | null;
  plte: Uint8Array | null;
  trns: Uint8Array | null;
  gama: Uint8Array | null;
  chrm: Uint8Array | null;
  srgb: Uint8Array | null;
  readonly idats: Uint8Array[];
  idatEnded: boolean;
  ended: boolean;
};

function applyColorChunk(
  state: ChunkState,
  type: string,
  data: Uint8Array,
): void {
  if (state.idats.length > 0) return;
  if (type === "gAMA" && state.gama === null && data.length === 4)
    state.gama = data;
  if (type === "cHRM" && state.chrm === null && data.length === 32)
    state.chrm = data;
  if (
    type === "sRGB" &&
    state.srgb === null &&
    data.length === 1 &&
    (data[0] ?? 4) <= 3
  )
    state.srgb = data;
}

function isCriticalChunk(type: string): boolean {
  const first = type.charCodeAt(0);
  return first >= 65 && first <= 90;
}

function applyAncillary(
  state: ChunkState,
  ihdr: Ihdr,
  type: string,
  data: Uint8Array,
): Refused | null {
  if (type === "PLTE") {
    if (state.plte !== null || state.idats.length > 0 || !validPlte(ihdr, data))
      return refuse("The PNG palette chunk is invalid");
    state.plte = data;
    return null;
  }
  if (isCriticalChunk(type))
    return refuse(`The PNG has an unknown critical chunk (${type})`);
  if (type === "tRNS") {
    if (
      state.trns !== null ||
      state.idats.length > 0 ||
      !validTrns(ihdr, state.plte, data)
    )
      return refuse("The PNG transparency chunk is invalid");
    state.trns = data;
    return null;
  }
  applyColorChunk(state, type, data);
  return null;
}

function applyChunk(
  state: ChunkState,
  type: string,
  data: Uint8Array,
): Refused | null {
  if (state.ihdr === null) {
    if (type !== "IHDR") return refuse("The PNG does not start with IHDR");
    const ihdr = parseIhdr(data);
    if (!ihdr.ok) return ihdr;
    state.ihdr = ihdr.value;
    return null;
  }
  if (type === "IHDR") return refuse("The PNG has more than one IHDR chunk");
  if (type === "IDAT") {
    if (state.idatEnded)
      return refuse("The PNG IDAT chunks are not consecutive");
    state.idats.push(data);
    return null;
  }
  if (state.idats.length > 0) state.idatEnded = true;
  if (type === "IEND") {
    if (data.length !== 0) return refuse("The PNG IEND chunk is not empty");
    state.ended = true;
    return null;
  }
  return applyAncillary(state, state.ihdr, type, data);
}

type RawChunk = {
  readonly type: string;
  readonly data: Uint8Array;
  readonly nextOffset: number;
};

function readNextChunk(bytes: Uint8Array, offset: number): Parsed<RawChunk> {
  if (offset + 12 > bytes.length)
    return refuse("The PNG ends in the middle of a chunk");
  const length = readUint32(bytes, offset);
  if (length > maxChunkLength || offset + 12 + length > bytes.length)
    return refuse("A PNG chunk length runs past the end of the file");
  if (!isChunkType(bytes, offset + 4))
    return refuse("A PNG chunk has an invalid type");
  const body = bytes.subarray(offset + 4, offset + 8 + length);
  if (crc32(body) >>> 0 !== readUint32(bytes, offset + 8 + length))
    return refuse("A PNG chunk failed its CRC check");
  const type = String.fromCharCode(
    body[0] ?? 0,
    body[1] ?? 0,
    body[2] ?? 0,
    body[3] ?? 0,
  );
  return {
    ok: true,
    value: {
      type,
      data: bytes.subarray(offset + 8, offset + 8 + length),
      nextOffset: offset + 12 + length,
    },
  };
}

function finalizeChunks(state: ChunkState): Parsed<CollectedPng> {
  if (state.ihdr === null || !state.ended)
    return refuse("The PNG is missing its IEND chunk");
  if (state.ihdr.colorType === 3 && state.plte === null)
    return refuse("An indexed PNG must include a PLTE chunk");
  if (state.idats.length === 0) return refuse("The PNG has no IDAT image data");
  return {
    ok: true,
    value: {
      ihdr: state.ihdr,
      plte: state.plte,
      trns: state.trns,
      gama: state.gama,
      chrm: state.chrm,
      srgb: state.srgb,
      idats: state.idats,
    },
  };
}

function collectChunks(bytes: Uint8Array): Parsed<CollectedPng> {
  if (!hasSignature(bytes))
    return refuse("The file does not have the PNG signature");
  const state: ChunkState = {
    ihdr: null,
    plte: null,
    trns: null,
    gama: null,
    chrm: null,
    srgb: null,
    idats: [],
    idatEnded: false,
    ended: false,
  };
  let offset = pngSignature.length;
  while (offset < bytes.length && !state.ended) {
    const chunk = readNextChunk(bytes, offset);
    if (!chunk.ok) return chunk;
    const problem = applyChunk(state, chunk.value.type, chunk.value.data);
    if (problem !== null) return problem;
    offset = chunk.value.nextOffset;
  }
  return finalizeChunks(state);
}

function passShapesFor(ihdr: Ihdr): readonly PassShape[] {
  const bpp = ihdr.channels * ihdr.bitDepth;
  if (ihdr.interlace === 0)
    return [
      {
        width: ihdr.width,
        rows: ihdr.height,
        rowBytes: Math.ceil((ihdr.width * bpp) / 8),
      },
    ];
  const shapes: PassShape[] = [];
  for (const [xStart, xStep, yStart, yStep] of adam7Passes) {
    const passWidth =
      ihdr.width > xStart ? Math.ceil((ihdr.width - xStart) / xStep) : 0;
    const passHeight =
      ihdr.height > yStart ? Math.ceil((ihdr.height - yStart) / yStep) : 0;
    if (passWidth > 0 && passHeight > 0)
      shapes.push({
        width: passWidth,
        rows: passHeight,
        rowBytes: Math.ceil((passWidth * bpp) / 8),
      });
  }
  return shapes;
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function hasValidFilters(
  raw: Uint8Array,
  shapes: readonly PassShape[],
): boolean {
  let offset = 0;
  for (const { rows, rowBytes } of shapes) {
    for (let row = 0; row < rows; row += 1) {
      if ((raw[offset] ?? 255) > 4) return false;
      offset += 1 + rowBytes;
    }
  }
  return offset === raw.length;
}

function encodeChunk(type: string, data: Uint8Array): Uint8Array {
  const body = new Uint8Array(4 + data.length);
  for (let index = 0; index < 4; index += 1)
    body[index] = type.charCodeAt(index);
  body.set(data, 4);
  const out = new Uint8Array(12 + data.length);
  out.set(writeUint32(data.length), 0);
  out.set(body, 4);
  out.set(writeUint32(crc32(body) >>> 0), 8 + data.length);
  return out;
}

function inflatePixels(
  idat: Uint8Array,
  expectedLength: number,
): Parsed<Uint8Array> {
  try {
    const inflated = new Uint8Array(
      inflateSync(idat, { maxOutputLength: expectedLength }),
    );
    return inflated.length === expectedLength
      ? { ok: true, value: inflated }
      : refuse("The PNG pixel data does not match the dimensions in IHDR");
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return refuse(
      `The PNG pixel data could not be inflated within its header size (${detail})`,
    );
  }
}

export function parsePictureBytes(bytes: Uint8Array): Parsed<Uint8Array> {
  if (bytes.length > pictureByteLimit)
    return refuse("The PNG file is larger than 20 MiB");
  const collected = collectChunks(bytes);
  if (!collected.ok) return collected;
  const { ihdr, plte, trns, gama, chrm, srgb, idats } = collected.value;
  const shapes = passShapesFor(ihdr);
  const expectedLength = shapes.reduce(
    (sum, shape) => sum + shape.rows * (1 + shape.rowBytes),
    0,
  );
  const inflated = inflatePixels(concatBytes(idats), expectedLength);
  if (!inflated.ok) return inflated;
  if (!hasValidFilters(inflated.value, shapes))
    return refuse("A PNG scanline has an invalid filter byte");
  const chunks: Uint8Array[] = [pngSignature, encodeChunk("IHDR", ihdr.raw)];
  if (gama !== null) chunks.push(encodeChunk("gAMA", gama));
  if (chrm !== null) chunks.push(encodeChunk("cHRM", chrm));
  if (srgb !== null) chunks.push(encodeChunk("sRGB", srgb));
  if (ihdr.colorType === 3 && plte !== null) {
    const cleaned = pictureBytesFor(
      inflated.value,
      shapes,
      ihdr.bitDepth,
      plte,
      trns,
    );
    if (!cleaned.ok) return refuse(cleaned.cause);
    chunks.push(encodeChunk("PLTE", cleaned.plte));
    if (cleaned.trns !== null) chunks.push(encodeChunk("tRNS", cleaned.trns));
  } else if (trns !== null) {
    chunks.push(encodeChunk("tRNS", trns));
  }
  chunks.push(encodeChunk("IDAT", new Uint8Array(deflateSync(inflated.value))));
  chunks.push(encodeChunk("IEND", new Uint8Array(0)));
  return { ok: true, value: concatBytes(chunks) };
}
