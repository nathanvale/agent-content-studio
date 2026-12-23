import { crc32, deflateSync, inflateSync } from "node:zlib";

export const pictureSignature = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

export type PictureColorType = 0 | 2 | 3 | 4 | 6;
export type PictureBitDepth = 1 | 2 | 4 | 8 | 16;

type PictureSpec = {
  readonly width: number;
  readonly height: number;
  readonly colorType: PictureColorType;
  readonly bitDepth: PictureBitDepth;
  readonly interlace: 0 | 1;
  readonly seed?: number;
  readonly extraChunks?: readonly {
    readonly type: string;
    readonly data: Uint8Array;
  }[];
  readonly afterZlib?: Uint8Array;
  readonly afterIend?: Uint8Array;
  readonly includeGamma?: boolean;
  readonly includeSrgb?: boolean;
  readonly includeChrm?: boolean;
  readonly includeTrns?: boolean;
};

function uint32Bytes(value: number): Uint8Array {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value >>> 0, false);
  return bytes;
}

export function pictureChunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = new TextEncoder().encode(type);
  const body = new Uint8Array(4 + data.length);
  body.set(typeBytes, 0);
  body.set(data, 4);
  const crc = crc32(body) >>> 0;
  const out = new Uint8Array(12 + data.length);
  out.set(uint32Bytes(data.length), 0);
  out.set(body, 4);
  out.set(uint32Bytes(crc), 8 + data.length);
  return out;
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  return new Uint8Array(Buffer.concat(parts));
}

const channelsByType: Readonly<Record<PictureColorType, number>> = {
  0: 1,
  2: 3,
  3: 1,
  4: 2,
  6: 4,
};

const adam7Offsets = [
  { x0: 0, dx: 8, y0: 0, dy: 8 },
  { x0: 4, dx: 8, y0: 0, dy: 8 },
  { x0: 0, dx: 4, y0: 4, dy: 8 },
  { x0: 2, dx: 4, y0: 0, dy: 4 },
  { x0: 0, dx: 2, y0: 2, dy: 4 },
  { x0: 1, dx: 2, y0: 0, dy: 2 },
  { x0: 0, dx: 1, y0: 1, dy: 2 },
] as const;

function passShapes(spec: PictureSpec): { rows: number; rowBytes: number }[] {
  const bpp = channelsByType[spec.colorType] * spec.bitDepth;
  if (spec.interlace === 0)
    return [
      {
        rows: spec.height,
        rowBytes: Math.ceil((spec.width * bpp) / 8),
      },
    ];
  const shapes: { rows: number; rowBytes: number }[] = [];
  for (const { x0, dx, y0, dy } of adam7Offsets) {
    const w = spec.width > x0 ? Math.ceil((spec.width - x0) / dx) : 0;
    const h = spec.height > y0 ? Math.ceil((spec.height - y0) / dy) : 0;
    if (w > 0 && h > 0)
      shapes.push({ rows: h, rowBytes: Math.ceil((w * bpp) / 8) });
  }
  return shapes;
}

function makeRawScanlines(spec: PictureSpec): Uint8Array {
  const shapes = passShapes(spec);
  let state = (spec.seed ?? 17) >>> 0;
  const next = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return (state >>> 24) & 0xff;
  };
  const rows: Uint8Array[] = [];
  for (const { rows: count, rowBytes } of shapes) {
    for (let y = 0; y < count; y += 1) {
      const row = new Uint8Array(1 + rowBytes);
      row[0] = y % 5;
      for (let x = 0; x < rowBytes; x += 1) row[1 + x] = next();
      rows.push(row);
    }
  }
  return concatBytes(rows);
}

function paletteAndTransparencyChunks(spec: PictureSpec): Uint8Array[] {
  const chunks: Uint8Array[] = [];
  if (spec.colorType === 3) {
    const entries = Math.min(1 << spec.bitDepth, 256);
    const palette = new Uint8Array(entries * 3);
    for (let i = 0; i < palette.length; i += 1) palette[i] = (i * 19) & 0xff;
    chunks.push(pictureChunk("PLTE", palette));
    if (spec.includeTrns)
      chunks.push(pictureChunk("tRNS", new Uint8Array([255, 128])));
    return chunks;
  }
  if (!spec.includeTrns) return chunks;
  if (spec.colorType === 0)
    chunks.push(pictureChunk("tRNS", new Uint8Array(2)));
  if (spec.colorType === 2)
    chunks.push(pictureChunk("tRNS", new Uint8Array(6)));
  return chunks;
}

export function createPictureBytes(spec: PictureSpec): Uint8Array {
  const ihdr = new Uint8Array(13);
  const view = new DataView(ihdr.buffer);
  view.setUint32(0, spec.width, false);
  view.setUint32(4, spec.height, false);
  ihdr[8] = spec.bitDepth;
  ihdr[9] = spec.colorType;
  ihdr[12] = spec.interlace;

  const chunks: Uint8Array[] = [pictureSignature, pictureChunk("IHDR", ihdr)];
  if (spec.includeGamma) chunks.push(pictureChunk("gAMA", uint32Bytes(45455)));
  if (spec.includeSrgb) chunks.push(pictureChunk("sRGB", new Uint8Array([0])));
  if (spec.includeChrm) chunks.push(pictureChunk("cHRM", new Uint8Array(32)));
  chunks.push(...paletteAndTransparencyChunks(spec));
  for (const extra of spec.extraChunks ?? [])
    chunks.push(pictureChunk(extra.type, extra.data));

  const compressed = new Uint8Array(deflateSync(makeRawScanlines(spec)));
  const idatPayload =
    spec.afterZlib === undefined
      ? compressed
      : concatBytes([compressed, spec.afterZlib]);
  chunks.push(pictureChunk("IDAT", idatPayload));
  chunks.push(pictureChunk("IEND", new Uint8Array(0)));
  if (spec.afterIend !== undefined) chunks.push(spec.afterIend);
  return concatBytes(chunks);
}

export function decodePictureBytes(bytes: Uint8Array): {
  readonly chunks: readonly string[];
  readonly chunkData: ReadonlyMap<string, Uint8Array>;
  readonly scanlines: Uint8Array;
} {
  let offset = 8;
  const chunks: string[] = [];
  const chunkData = new Map<string, Uint8Array>();
  const idats: Uint8Array[] = [];
  while (offset + 12 <= bytes.length) {
    const view = new DataView(bytes.buffer, bytes.byteOffset + offset, 4);
    const length = view.getUint32(0, false);
    const type = new TextDecoder().decode(
      bytes.subarray(offset + 4, offset + 8),
    );
    const data = bytes.subarray(offset + 8, offset + 8 + length);
    chunks.push(type);
    chunkData.set(type, data);
    if (type === "IDAT") idats.push(data);
    offset += 12 + length;
    if (type === "IEND") break;
  }
  return {
    chunks,
    chunkData,
    scanlines: new Uint8Array(inflateSync(concatBytes(idats))),
  };
}
