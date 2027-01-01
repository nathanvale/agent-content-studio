import { RunKey } from "../artifact/rules.ts";
import type { ArtifactKey } from "../artifact/rules.ts";
import { sentPictureOf, sentPicturePath } from "../catalogue/sent-picture.ts";
import { hasSentRecord } from "../catalogue/sent-record.ts";
import type { InfographicArtifact } from "../catalogue/artifact-record.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import { sha256Of } from "../keep/rules.ts";
import { decodeStrict } from "../shared/strict-text.ts";
import type { CauseRefused } from "./preflight.ts";

type Unreadable = CauseRefused<"DOMAIN_STATE_UNREADABLE">;

function unreadable(key: ArtifactKey, what: string): Unreadable {
  return {
    ok: false,
    causeCode: "DOMAIN_STATE_UNREADABLE",
    message: `The ${what} of ${key.text} cannot be read from user state, or it changed after it was saved. Restore it, or make a new one with infographic make plan.`,
  };
}

function sentCopyPath(
  { root }: Catalogue,
  key: ArtifactKey,
  imageSha256: string,
): string | null {
  const run = RunKey.parse(key.text.slice("art-".length));
  if (!run.ok) return null;
  for (let number = 1; hasSentRecord(root, run.value, number); number += 1) {
    const attempt = { run: run.value, number };
    const copy = sentPictureOf(root, attempt, "picture");
    if (copy.kind === "read" && sha256Of(copy.image) === imageSha256)
      return sentPicturePath(root, attempt, "picture");
  }
  return null;
}

type SavedInfographic = {
  readonly ok: true;
  readonly image: Uint8Array;
  readonly imagePath: string;
  readonly note: Uint8Array;
  readonly noteText: string;
};

export function savedInfographic(
  catalogue: Catalogue,
  { key, stage, imageSha256, provenance }: InfographicArtifact,
): SavedInfographic | Unreadable {
  const imagePath = catalogue.imagePath(key, stage);
  const image = catalogue.readBytes(imagePath);
  if (image.kind !== "read" || sha256Of(image.bytes) !== imageSha256) {
    const copy = sentCopyPath(catalogue, key, imageSha256);
    return copy === null
      ? unreadable(key, "picture")
      : {
          ok: false,
          causeCode: "DOMAIN_STATE_UNREADABLE",
          message: `The picture of ${key.text} cannot be read from user state, or it changed after it was saved. An exact copy is at ${copy}. Copy that file to ${imagePath}, then run this command again.`,
        };
  }
  const note = catalogue.readBytes(catalogue.sourcePath(key));
  if (note.kind !== "read" || sha256Of(note.bytes) !== provenance.sourceSha256)
    return unreadable(key, "note");
  const decoded = decodeStrict(note.bytes);
  return decoded.kind === "ok"
    ? {
        ok: true,
        image: image.bytes,
        imagePath,
        note: note.bytes,
        noteText: decoded.text,
      }
    : unreadable(key, "note");
}
