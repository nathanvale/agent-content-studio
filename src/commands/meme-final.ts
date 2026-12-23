import type { MemeImageRecord } from "../catalogue/artifact-record.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import { decodeStrict } from "../catalogue/strict-text.ts";
import { sha256Of } from "../keep/rules.ts";
import type { FinalPlan } from "./artifact-final.ts";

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

export function memeImageFinal(
  catalogue: Catalogue,
  preview: MemeImageRecord,
): FinalPlan {
  const { key, kind, pictureSha256, provenance } = preview;
  const refused = (what: string) =>
    ({
      ok: false,
      causeCode: "DOMAIN_STATE_UNREADABLE",
      message: `The ${what} of ${key.text} cannot be read from user state, or it changed after it was saved. Restore it, or start a new Run with meme make plan.`,
    }) as const;
  const bytes = bytesWith(
    catalogue,
    catalogue.picturePath(key, "preview"),
    pictureSha256,
  );
  if (bytes === undefined) return refused("picture");
  const concept = bytesWith(
    catalogue,
    catalogue.conceptPath(key),
    provenance.conceptSha256,
  );
  const decoded = concept === undefined ? undefined : decodeStrict(concept);
  if (decoded?.kind !== "ok") return refused("Concept");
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
