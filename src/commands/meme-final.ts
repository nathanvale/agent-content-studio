import type { ArtifactKey } from "../artifact/rules.ts";
import type { MemeImageRecord } from "../catalogue/artifact-record.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import { decodeStrict } from "../catalogue/strict-text.ts";
import { sha256Of } from "../keep/rules.ts";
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
  what: "picture" | "Concept",
): CauseRefused<"DOMAIN_STATE_UNREADABLE"> {
  return {
    ok: false,
    causeCode: "DOMAIN_STATE_UNREADABLE",
    message: `The ${what} of ${key.text} cannot be read from user state, or it changed after it was saved. Restore it, or start a new Run with meme make plan.`,
  };
}

export function memeImageBytes(
  catalogue: Catalogue,
  { key, stage, pictureSha256 }: MemeImageRecord,
):
  | { readonly ok: true; readonly bytes: Uint8Array }
  | CauseRefused<"DOMAIN_STATE_UNREADABLE"> {
  const path = catalogue.picturePath(key, stage);
  const bytes = bytesWith(catalogue, path, pictureSha256);
  return bytes === undefined ? changed(key, "picture") : { ok: true, bytes };
}

export function memeImageFinal(
  catalogue: Catalogue,
  preview: MemeImageRecord,
): FinalPlan {
  const { key, kind, pictureSha256, provenance } = preview;
  const saved = memeImageBytes(catalogue, preview);
  if (!saved.ok) return saved;
  const { bytes } = saved;
  const concept = bytesWith(
    catalogue,
    catalogue.conceptPath(key),
    provenance.conceptSha256,
  );
  const decoded = concept === undefined ? undefined : decodeStrict(concept);
  if (decoded?.kind !== "ok") return changed(key, "Concept");
  return {
    ok: true,
    start: () =>
      Promise.resolve({
        ok: true,
        scope: { resources: [{ resource: "artifact", key: key.text }] },
        step: async (transaction) => {
          await transaction.notNeeded({
            effect: "job.start",
            reason: "A picture becomes final exactly as it is.",
          });
          return {
            ending: { kind: "ended", ending: { kind: "unconfirmed" } },
            made: {
              bytes,
              path: catalogue.picturePath(key, "final"),
              madeFrom: decoded.text,
              parts: { kind, pictureSha256, provenance },
            },
          };
        },
      }),
  };
}
