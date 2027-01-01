import type { ArtifactContent } from "../catalogue/artifact-record.ts";
import type { ArtifactRecord } from "../catalogue/catalogue.ts";
import type { KeepCopy } from "../keep/rules.ts";
import type { FinalPlan } from "./artifact-final.ts";
import type { CauseRefused } from "./preflight.ts";
import type { ReadableCopyTarget } from "./readable-promote.ts";

type PictureRecord = Exclude<ArtifactRecord, { kind: "audio-overview" }>;

type PictureFiles<Preview extends PictureRecord> = {
  readonly ok: true;
  readonly bytes: Uint8Array;
  readonly finalPath: string;
  readonly copy: KeepCopy;
  readonly beforeKeep?: () => Promise<void>;
  readonly readable?: ReadableCopyTarget | null;
  readonly parts: Extract<ArtifactContent, { kind: Preview["kind"] }>;
};

type PictureKind<Preview extends PictureRecord> = {
  readonly words: { readonly approving: string; readonly record: string };
  readonly previewOf: (record: ArtifactRecord) => Preview | null;
  readonly filesOf: (
    preview: Preview,
  ) =>
    | PictureFiles<Preview>
    | CauseRefused<"DOMAIN_STATE_UNREADABLE" | "DOMAIN_DESCRIPTION_REFUSED">;
  readonly checkYes?: (
    preview: Preview,
    files: PictureFiles<Preview>,
    yes: string,
  ) =>
    | { readonly ok: true; readonly readable: ReadableCopyTarget | null }
    | CauseRefused<"DOMAIN_KEEP_REFUSED" | "DOMAIN_YES_MISMATCH">;
};

export function pictureFinal<Preview extends PictureRecord>(
  kind: PictureKind<Preview>,
  preview: Preview,
  yes: string | undefined,
): FinalPlan {
  const key = preview.key.text;
  const nothing = `This command promoted and kept nothing for ${key}`;
  if (yes === undefined)
    return {
      ok: false,
      causeCode: "DOMAIN_YES_MISMATCH",
      message: `${nothing}: approving ${kind.words.approving} requires --yes from artifact promote plan ${key}.`,
    };
  const mismatch = `${nothing}: --yes does not match the Keep copy fingerprint. Run artifact promote plan ${key} to review it and get a fresh yes.`;
  const planned = kind.filesOf(preview);
  if (!planned.ok) return planned;
  const checkedYes =
    kind.checkYes !== undefined
      ? kind.checkYes(preview, planned, yes)
      : yes === planned.copy.contentHash
        ? ({ ok: true, readable: null } as const)
        : ({
            ok: false,
            causeCode: "DOMAIN_YES_MISMATCH",
            message: mismatch,
          } as const);
  if (!checkedYes.ok) return checkedYes;
  return {
    ok: true,
    contentHash: planned.copy.contentHash,
    copy: planned.copy,
    readable: checkedYes.readable,
    start: () =>
      Promise.resolve({
        ok: true,
        scope: { resources: [{ resource: "artifact", key }] },
        step: async (transaction, record) => {
          const fresh = kind.previewOf(record);
          const checked =
            fresh === null
              ? ({
                  ok: false,
                  causeCode: "DOMAIN_STATE_UNREADABLE",
                  message: `The record of ${key} is no longer ${kind.words.record}.`,
                } as const)
              : kind.filesOf(fresh);
          if (!checked.ok)
            return {
              ending: {
                kind: "refused",
                causeCode: "DOMAIN_STATE_UNREADABLE",
                message: checked.message,
              },
              made: null,
            };
          const freshYes =
            kind.checkYes !== undefined && fresh !== null
              ? kind.checkYes(fresh, checked, yes)
              : yes === checked.copy.contentHash
                ? ({ ok: true, readable: null } as const)
                : ({
                    ok: false,
                    causeCode: "DOMAIN_YES_MISMATCH",
                    message: mismatch,
                  } as const);
          if (!freshYes.ok)
            return {
              ending:
                freshYes.causeCode === "DOMAIN_YES_MISMATCH"
                  ? { kind: "yes-mismatch", message: freshYes.message }
                  : {
                      kind: "refused",
                      causeCode: "DOMAIN_STATE_UNREADABLE",
                      message: freshYes.message,
                    },
              made: null,
            };
          await transaction.notNeeded({
            effect: "job.start",
            reason: "A picture becomes final exactly as it is.",
          });
          const { bytes, finalPath, copy, parts, beforeKeep } = checked;
          return {
            ending: { kind: "ended", ending: { kind: "unconfirmed" } },
            made: {
              bytes,
              path: finalPath,
              copy,
              parts,
              beforeKeep,
              readable: freshYes.readable,
            },
          };
        },
      }),
  };
}
