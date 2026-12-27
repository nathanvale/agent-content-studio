import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { createPictureBytes } from "./picture-bytes.ts";

type SamplePictureKind =
  | "png"
  | "jpeg"
  | "gif"
  | "webp"
  | "heic"
  | "heif"
  | "avif";

export const samplePictureKinds: readonly SamplePictureKind[] = [
  "png",
  "jpeg",
  "gif",
  "webp",
  "heic",
  "heif",
  "avif",
];

function ftypBox(brand: string, seed: number): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes[3] = 24;
  bytes.set(new TextEncoder().encode("ftyp"), 4);
  bytes.set(new TextEncoder().encode(brand), 8);
  bytes.set(new TextEncoder().encode(brand), 16);
  bytes[20] = seed & 0xff;
  bytes[21] = (seed >> 8) & 0xff;
  bytes[22] = 0x5a;
  bytes[23] = 0xa5;
  return bytes;
}

export function pictureFixture(
  kind: SamplePictureKind,
  seed: number,
  textChunk?: string,
): Uint8Array {
  const tag = new Uint8Array([seed & 0xff, (seed >> 8) & 0xff, 0x33, 0x77]);
  switch (kind) {
    case "png":
      return createPictureBytes({
        width: 4,
        height: 4,
        colorType: 6,
        bitDepth: 8,
        interlace: 0,
        seed,
        ...(textChunk === undefined
          ? {}
          : {
              extraChunks: [
                {
                  type: "tEXt",
                  data: new TextEncoder().encode(`Note\0${textChunk}`),
                },
              ],
            }),
      });
    case "jpeg":
      return new Uint8Array([
        0xff,
        0xd8,
        0xff,
        0xe0,
        0x00,
        0x10,
        0x4a,
        0x46,
        0x49,
        0x46,
        0x00,
        0x01,
        ...tag,
        0xff,
        0xd9,
      ]);
    case "gif":
      return new Uint8Array([
        0x47,
        0x49,
        0x46,
        0x38,
        0x39,
        0x61,
        0x01,
        0x00,
        0x01,
        0x00,
        ...tag,
        0x3b,
      ]);
    case "webp":
      return new Uint8Array([
        0x52,
        0x49,
        0x46,
        0x46,
        0x14,
        0x00,
        0x00,
        0x00,
        0x57,
        0x45,
        0x42,
        0x50,
        0x56,
        0x50,
        0x38,
        0x20,
        ...tag,
      ]);
    case "heic":
      return ftypBox("heic", seed);
    case "heif":
      return ftypBox("mif1", seed);
    case "avif":
      return ftypBox("avif", seed);
    default: {
      const unhandled: never = kind;
      return unhandled;
    }
  }
}

export function containsBytes(
  haystack: Uint8Array,
  needle: Uint8Array,
): boolean {
  if (needle.length === 0 || needle.length > haystack.length) return false;
  return Buffer.from(
    haystack.buffer,
    haystack.byteOffset,
    haystack.byteLength,
  ).includes(Buffer.from(needle.buffer, needle.byteOffset, needle.byteLength));
}

export function listFilesRecursively(root: string): readonly string[] {
  const found: string[] = [];
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder)) {
      const full = join(folder, entry);
      if (statSync(full).isDirectory()) walk(full);
      else found.push(full);
    }
  };
  walk(root);
  return found.toSorted();
}

export function filesContainingBytes(
  root: string,
  needles: readonly Uint8Array[],
): readonly string[] {
  const matches: string[] = [];
  for (const path of listFilesRecursively(root)) {
    const content = new Uint8Array(readFileSync(path));
    if (needles.some((needle) => containsBytes(content, needle)))
      matches.push(path);
  }
  return matches;
}
