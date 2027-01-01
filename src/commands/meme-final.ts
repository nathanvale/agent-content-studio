import type { ArtifactKey } from "../artifact/rules.ts";
import type { MemeImageRecord } from "../catalogue/artifact-record.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import { decodeStrict, parseStrictJson } from "../shared/strict-text.ts";
import { parseConcept } from "../concept/rules.ts";
import type { Concept, ReferenceRole } from "../concept/rules.ts";
import { keepCopyFor, sha256Of, studioMarkOf } from "../keep/rules.ts";
import type { KeepCopy, KeepEntry } from "../keep/rules.ts";
import type { FinalPlan } from "./artifact-final.ts";
import { pictureFinal } from "./picture-final.ts";
import type { CauseRefused } from "./preflight.ts";
import { resolveMemeReadableTarget } from "./readable-promote.ts";
import type { Wiring } from "./wiring.ts";

function bytesWith(
  catalogue: Catalogue,
  path: string,
  sha256: string,
): Uint8Array | undefined {
  const read = catalogue.readBytes(path);
  return read.kind === "read" && sha256Of(read.bytes) === sha256
    ? read.bytes
    : undefined;
}

function changed(
  key: ArtifactKey,
  what: "picture" | "Concept" | "reference image",
): CauseRefused<"DOMAIN_STATE_UNREADABLE"> {
  return {
    ok: false,
    causeCode: "DOMAIN_STATE_UNREADABLE",
    message: `The ${what} of ${key.text} cannot be read from user state, or it changed after it was saved. Restore it, or start a new Run with meme make plan.`,
  };
}

type SavedReferenceView = {
  readonly role: ReferenceRole;
  readonly sha256: string;
  readonly path: string;
};

export function memeImageBytes(
  catalogue: Catalogue,
  { key, stage, imageSha256 }: MemeImageRecord,
):
  | { readonly ok: true; readonly bytes: Uint8Array }
  | CauseRefused<"DOMAIN_STATE_UNREADABLE"> {
  const path = catalogue.imagePath(key, stage);
  const bytes = bytesWith(catalogue, path, imageSha256);
  return bytes === undefined ? changed(key, "picture") : { ok: true, bytes };
}

type MemeKeepReady = {
  readonly ok: true;
  readonly bytes: Uint8Array;
  readonly imagePath: string;
  readonly finalPath: string;
  readonly concept: Concept;
  readonly references: readonly SavedReferenceView[];
  readonly copy: KeepCopy;
  readonly parts: Pick<MemeImageRecord, "kind" | "imageSha256" | "provenance">;
};

export function memeKeepPlan(
  catalogue: Catalogue,
  preview: MemeImageRecord,
): MemeKeepReady | CauseRefused<"DOMAIN_STATE_UNREADABLE"> {
  const { key, kind, imageSha256, provenance } = preview;
  const saved = memeImageBytes(catalogue, preview);
  if (!saved.ok) return saved;
  const conceptBytes = bytesWith(
    catalogue,
    catalogue.conceptPath(key),
    provenance.conceptSha256,
  );
  if (conceptBytes === undefined) return changed(key, "Concept");
  const decoded = decodeStrict(conceptBytes);
  const json = parseStrictJson(conceptBytes);
  if (decoded.kind !== "ok" || json.kind !== "ok")
    return changed(key, "Concept");
  const concept = parseConcept(json.value);
  if (!concept.ok) return changed(key, "Concept");
  const references: SavedReferenceView[] = [];
  const extraFiles: KeepEntry[] = [];
  for (let index = 0; index < provenance.references.length; index += 1) {
    const reference = provenance.references[index];
    if (reference === undefined) continue;
    const savedPath = catalogue.referencePath(key, index + 1);
    const referenceBytes = bytesWith(catalogue, savedPath, reference.sha256);
    if (referenceBytes === undefined) return changed(key, "reference image");
    references.push({
      role: reference.role,
      sha256: reference.sha256,
      path: savedPath,
    });
    extraFiles.push({
      path: `data/references/${String(index + 1)}.png`,
      bytes: referenceBytes,
    });
  }
  const copy = keepCopyFor({
    kind,
    artifact: key.text,
    bytes: saved.bytes,
    sourceText: decoded.text,
    provenance,
    extraFiles,
    madeBy: studioMarkOf(
      provenance.kind === "drawn" ? provenance.studio : null,
    ),
  });
  return {
    ok: true,
    bytes: saved.bytes,
    imagePath: catalogue.imagePath(key, preview.stage),
    finalPath: catalogue.imagePath(key, "final"),
    concept: concept.value,
    references,
    copy,
    parts: { kind, imageSha256, provenance },
  };
}

export function memeImageFinal(
  wiring: Wiring,
  catalogue: Catalogue,
  preview: MemeImageRecord,
  yes: string | undefined,
): FinalPlan {
  return pictureFinal(
    {
      words: { approving: "a meme", record: "a meme image" },
      previewOf: (record) => (record.kind === "meme-image" ? record : null),
      filesOf: (meme) => memeKeepPlan(catalogue, meme),
      checkYes: (meme, files, givenYes) => {
        const ready = memeKeepPlan(catalogue, meme);
        if (!ready.ok)
          return {
            ok: false,
            causeCode: "DOMAIN_YES_MISMATCH",
            message: ready.message,
          };
        const resolved = resolveMemeReadableTarget({
          wiring,
          preview: meme,
          concept: ready.concept,
          bytes: files.bytes,
          contentHash: files.copy.contentHash,
          yes: givenYes,
        });
        return resolved.ok ? { ok: true, readable: resolved.target } : resolved;
      },
    },
    preview,
    yes,
  );
}
