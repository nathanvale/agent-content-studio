import type { MemeAnswer, StoredMemeAnswer } from "../concept/answer/rules.ts";
import { sha256Of } from "../keep/rules.ts";
import type { Parsed, Refused } from "../pack/rules.ts";
import { readBytes } from "../shared/read-bytes.ts";
import { parsePictureBytes, pictureByteLimit } from "./picture-bytes.ts";

export type AnswerPicture = {
  readonly with: MemeAnswer["with"];
  readonly original: string;
  readonly originalSha256: string;
  readonly cleanedSha256: string | null;
};

const pngSignature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const jpegSignature = [0xff, 0xd8, 0xff] as const;
const gif87Signature = [0x47, 0x49, 0x46, 0x38, 0x37, 0x61] as const;
const gif89Signature = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61] as const;
const riffSignature = [0x52, 0x49, 0x46, 0x46] as const;
const webpSignature = [0x57, 0x45, 0x42, 0x50] as const;
const ftypSignature = [0x66, 0x74, 0x79, 0x70] as const;

const ftypImageBrands = new Set([
  "heic",
  "heix",
  "hevc",
  "hevx",
  "mif1",
  "msf1",
  "heim",
  "heis",
  "hevm",
  "hevs",
  "avif",
  "avis",
]);

function matchesAt(
  bytes: Uint8Array,
  offset: number,
  expected: readonly number[],
): boolean {
  if (bytes.length < offset + expected.length) return false;
  for (let index = 0; index < expected.length; index += 1) {
    if (bytes[offset + index] !== expected[index]) return false;
  }
  return true;
}

function asciiFour(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset] ?? 0,
    bytes[offset + 1] ?? 0,
    bytes[offset + 2] ?? 0,
    bytes[offset + 3] ?? 0,
  );
}

function isIsoImage(bytes: Uint8Array): boolean {
  if (bytes.length < 12 || !matchesAt(bytes, 4, ftypSignature)) return false;
  const boxSize = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(
    0,
    false,
  );
  const limit =
    boxSize === 0
      ? bytes.length
      : boxSize >= 12
        ? Math.min(boxSize, bytes.length)
        : 0;
  if (limit < 12) return false;
  if (ftypImageBrands.has(asciiFour(bytes, 8))) return true;
  for (let offset = 16; offset + 4 <= limit; offset += 4) {
    if (ftypImageBrands.has(asciiFour(bytes, offset))) return true;
  }
  return false;
}

function isSupportedPictureBytes(bytes: Uint8Array): boolean {
  if (matchesAt(bytes, 0, pngSignature)) return true;
  if (matchesAt(bytes, 0, jpegSignature)) return true;
  if (matchesAt(bytes, 0, gif87Signature)) return true;
  if (matchesAt(bytes, 0, gif89Signature)) return true;
  if (matchesAt(bytes, 0, riffSignature) && matchesAt(bytes, 8, webpSignature))
    return true;
  return isIsoImage(bytes);
}

function refuse(cause: string, repair: string): Refused {
  return { ok: false, cause, repair };
}

function refuseReadFailure(
  quoted: string,
  read: Exclude<ReturnType<typeof readBytes>, { readonly kind: "read" }>,
): Refused {
  switch (read.kind) {
    case "missing":
      return refuse(
        `No original picture ${quoted} is in the Concept file's folder`,
        `Put ${quoted} in the same folder as the Concept file, or fix answers.original in the Concept.`,
      );
    case "locked":
      return refuse(
        `The original picture ${quoted} cannot be read (${read.code})`,
        `Give your user read permission on ${quoted}, then run this command again.`,
      );
    case "unopened":
      return refuse(
        `The original picture ${quoted} cannot be opened (${read.code})`,
        `Check that ${quoted} is a readable regular file in the Concept file's folder, then run this command again.`,
      );
    case "refused":
      return read.reason === "over-limit"
        ? refuse(
            `The original picture ${quoted} is over the 20 MiB limit`,
            `Use a regular picture file of at most 20 MiB for ${quoted}, then run this command again.`,
          )
        : refuse(
            `The original picture ${quoted} cannot be used (${read.reason})`,
            `Place a regular picture file (not a symbolic link) of at most 20 MiB at ${quoted} in the Concept file's folder.`,
          );
    default: {
      const unhandled: never = read;
      return unhandled;
    }
  }
}

export function storedMemeAnswerOf(picture: AnswerPicture): StoredMemeAnswer {
  return { with: picture.with, originalSha256: picture.originalSha256 };
}

export function answerMatchesBytes(
  picture: AnswerPicture,
  candidateBytes: Uint8Array,
): boolean {
  const candidateSha = sha256Of(candidateBytes);
  if (candidateSha === picture.originalSha256) return true;
  return (
    picture.cleanedSha256 !== null && candidateSha === picture.cleanedSha256
  );
}

export function answerMatchesReference(
  picture: AnswerPicture,
  reference: { readonly sha256: string; readonly bytes: Uint8Array },
): boolean {
  if (reference.sha256 === picture.originalSha256) return true;
  if (picture.cleanedSha256 === null) return false;
  if (reference.sha256 === picture.cleanedSha256) return true;
  const cleaned = parsePictureBytes(reference.bytes);
  return cleaned.ok && sha256Of(cleaned.value) === picture.cleanedSha256;
}

export function readAnswerPicture(
  conceptFolder: string,
  answer: MemeAnswer,
  read: typeof readBytes = readBytes,
): Parsed<AnswerPicture> {
  const quoted = JSON.stringify(answer.original);
  const loaded = read(conceptFolder, answer.original, pictureByteLimit);
  if (loaded.kind !== "read") return refuseReadFailure(quoted, loaded);
  const { bytes } = loaded;
  if (bytes.length === 0)
    return refuse(
      `The original picture ${quoted} is empty`,
      `Replace ${quoted} with a non-empty PNG, JPEG, GIF, WebP, HEIC, HEIF or AVIF picture.`,
    );
  if (!isSupportedPictureBytes(bytes))
    return refuse(
      `The original picture ${quoted} is not a supported picture file`,
      `Replace ${quoted} with a PNG, JPEG, GIF, WebP, HEIC, HEIF or AVIF picture.`,
    );
  const originalSha256 = sha256Of(bytes);
  const cleaned = matchesAt(bytes, 0, pngSignature)
    ? parsePictureBytes(bytes)
    : null;
  const cleanedSha256 =
    cleaned !== null && cleaned.ok ? sha256Of(cleaned.value) : null;
  return {
    ok: true,
    value: {
      with: answer.with,
      original: answer.original,
      originalSha256,
      cleanedSha256,
    },
  };
}
