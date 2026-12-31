import type { ArtifactKey } from "../artifact/rules.ts";
import type { MemeImageRecord } from "../catalogue/artifact-record.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import { decodeStrict, parseStrictJson } from "../shared/strict-text.ts";
import { parseConcept } from "../concept/rules.ts";
import type { Concept, ReferenceRole } from "../concept/rules.ts";
import { keepCopyFor, sha256Of, studioMarkOf } from "../keep/rules.ts";
import type { KeepCopy, KeepEntry } from "../keep/rules.ts";
import type { FinalPlan } from "./artifact-final.ts";
import type { CauseRefused } from "./preflight.ts";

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

function yesMismatch(key: ArtifactKey): CauseRefused<"DOMAIN_YES_MISMATCH"> {
  return {
    ok: false,
    causeCode: "DOMAIN_YES_MISMATCH",
    message: `This command promoted and kept nothing for ${key.text}: --yes does not match the Keep copy fingerprint. Run artifact promote plan ${key.text} to review it and get a fresh yes.`,
  };
}

export function memeImageFinal(
  catalogue: Catalogue,
  preview: MemeImageRecord,
  yes: string | undefined,
): FinalPlan {
  const { key } = preview;
  if (yes === undefined)
    return {
      ok: false,
      causeCode: "DOMAIN_YES_MISMATCH",
      message: `This command promoted and kept nothing for ${key.text}: approving a meme requires --yes from artifact promote plan ${key.text}.`,
    };
  const planned = memeKeepPlan(catalogue, preview);
  if (!planned.ok) return planned;
  if (yes !== planned.copy.contentHash) return yesMismatch(key);
  return {
    ok: true,
    contentHash: planned.copy.contentHash,
    start: () =>
      Promise.resolve({
        ok: true,
        scope: { resources: [{ resource: "artifact", key: key.text }] },
        step: async (transaction, fresh) => {
          if (fresh.kind !== "meme-image")
            return {
              ending: {
                kind: "refused",
                causeCode: "DOMAIN_STATE_UNREADABLE",
                message: `The record of ${key.text} is no longer a meme image.`,
              },
              made: null,
            };
          const checked = memeKeepPlan(catalogue, fresh);
          if (!checked.ok)
            return {
              ending: {
                kind: "refused",
                causeCode: checked.causeCode,
                message: checked.message,
              },
              made: null,
            };
          if (yes !== checked.copy.contentHash)
            return {
              ending: {
                kind: "yes-mismatch",
                message: yesMismatch(key).message,
              },
              made: null,
            };
          await transaction.notNeeded({
            effect: "job.start",
            reason: "A picture becomes final exactly as it is.",
          });
          return {
            ending: { kind: "ended", ending: { kind: "unconfirmed" } },
            made: {
              bytes: checked.bytes,
              path: checked.finalPath,
              copy: checked.copy,
              parts: checked.parts,
            },
          };
        },
      }),
  };
}
