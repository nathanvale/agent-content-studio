import { crc32 } from "node:zlib";
import { referenceByteLimit } from "./rules.ts";

const pngSignature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const referencePixelLimit = 40_000_000;
const referenceSideLimit = 1024;
const keptChunks = new Set(["IHDR", "PLTE", "tRNS", "IDAT", "IEND"]);

function startsWithPng(bytes: Uint8Array): boolean {
  return (
    bytes.length >= pngSignature.length &&
    pngSignature.every((byte, index) => bytes[index] === byte)
  );
}

function hasJpegSignature(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  );
}

function hasWebpSignature(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  );
}

function allowedFormat(bytes: Uint8Array): boolean {
  return (
    startsWithPng(bytes) || hasJpegSignature(bytes) || hasWebpSignature(bytes)
  );
}

function readUint32(bytes: Uint8Array, offset: number): number {
  return new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(
    0,
    false,
  );
}

function readChunkAt(
  bytes: Uint8Array,
  offset: number,
): { readonly type: string; readonly end: number } | null {
  const length = readUint32(bytes, offset);
  const end = offset + 12 + length;
  if (length > 0x7fffffff || end > bytes.length) return null;
  const body = bytes.subarray(offset + 4, offset + 8 + length);
  if (crc32(body) >>> 0 !== readUint32(bytes, offset + 8 + length)) return null;
  const type = String.fromCharCode(
    body[0] ?? 0,
    body[1] ?? 0,
    body[2] ?? 0,
    body[3] ?? 0,
  );
  return { type, end };
}

function stripPngChunks(bytes: Uint8Array): Uint8Array | null {
  if (!startsWithPng(bytes)) return null;
  const kept: Uint8Array[] = [new Uint8Array(pngSignature)];
  let offset: number = pngSignature.length;
  let sawIhdr = false;
  let sawIend = false;
  while (offset + 12 <= bytes.length && !sawIend) {
    const chunk = readChunkAt(bytes, offset);
    if (chunk === null) return null;
    if (chunk.type === "IHDR") sawIhdr = true;
    if (chunk.type === "IEND") sawIend = true;
    if (keptChunks.has(chunk.type))
      kept.push(bytes.subarray(offset, chunk.end));
    offset = chunk.end;
  }
  return sawIhdr && sawIend ? new Uint8Array(Buffer.concat(kept)) : null;
}

export async function referencePictureFrom(
  bytes: Uint8Array,
): Promise<
  | { readonly ok: true; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly reason: string }
> {
  if (bytes.length === 0 || bytes.length > referenceByteLimit)
    return { ok: false, reason: "size-limit" };
  if (!allowedFormat(bytes)) return { ok: false, reason: "format" };
  try {
    const image = new Bun.Image(bytes, { maxPixels: referencePixelLimit });
    const meta = await image.metadata();
    if (
      meta.format !== "png" &&
      meta.format !== "jpeg" &&
      meta.format !== "webp"
    )
      return { ok: false, reason: "format" };
    if (meta.width * meta.height > referencePixelLimit)
      return { ok: false, reason: "pixel-limit" };
    const encoded = await image
      .resize(referenceSideLimit, referenceSideLimit, {
        fit: "inside",
        withoutEnlargement: true,
      })
      .png()
      .bytes();
    const stripped = stripPngChunks(encoded);
    return stripped !== null
      ? { ok: true, bytes: stripped }
      : { ok: false, reason: "chunks" };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ok: false, reason: detail };
  }
}
