import type { ArtifactKey } from "../artifact/rules.ts";
import { artifactKinds, decidePromote } from "../artifact/rules.ts";
import type { KindEntry } from "../artifact/rules.ts";
import type { ResolvedSettings } from "../settings/rules.ts";
import type { AudioOverviewRecord } from "../catalogue/artifact-record.ts";
import { artifactIn } from "../catalogue/catalogue.ts";
import type { ArtifactRecord, Catalogue } from "../catalogue/catalogue.ts";
import type { Source } from "../catalogue/source.ts";
import { sourceFromBytes } from "../catalogue/source.ts";
import type { CauseRefused } from "./preflight.ts";
import { settingsFor } from "./settings.ts";

type FoundPreview =
  | {
      readonly ok: true;
      readonly key: ArtifactKey;
      readonly preview: ArtifactRecord;
      readonly settings: ResolvedSettings;
    }
  | CauseRefused<
      | "DOMAIN_ARTIFACT_UNKNOWN"
      | "DOMAIN_ARTIFACT_NOT_PREVIEW"
      | "DOMAIN_IMAGE_FINAL"
      | "DOMAIN_STATE_UNREADABLE"
      | "DOMAIN_PACK_UNREADABLE"
    >;

export function findPreview(
  catalogue: Catalogue,
  packs: readonly unknown[],
  rawId: string,
): FoundPreview {
  const found = artifactIn(catalogue, rawId);
  if (!found.ok) return found;
  const { becomesFinal, settings: kindSettings }: KindEntry =
    artifactKinds[found.artifact.kind];
  if (found.artifact.stage === "final" && becomesFinal === "as-it-is")
    return {
      ok: false,
      causeCode: "DOMAIN_IMAGE_FINAL",
      message: `${found.artifact.key.text} is already final, and a final Artifact never changes.`,
    };
  const decided = decidePromote(found.artifact.stage);
  if (!decided.ok)
    return {
      ok: false,
      causeCode: "DOMAIN_ARTIFACT_NOT_PREVIEW",
      message: `${decided.cause}. ${decided.repair}`,
    };
  const settings =
    becomesFinal === "as-it-is"
      ? ({ ok: true, value: found.artifact.provenance.settings } as const)
      : settingsFor(kindSettings, packs, null);
  if (!settings.ok)
    return {
      ok: false,
      causeCode: "DOMAIN_PACK_UNREADABLE",
      message: `${settings.cause}. ${settings.repair}`,
    };
  return {
    ok: true,
    key: found.artifact.key,
    preview: found.artifact,
    settings: settings.value,
  };
}

export function sourceOf(
  catalogue: Catalogue,
  preview: AudioOverviewRecord,
):
  | { readonly ok: true; readonly source: Source }
  | CauseRefused<"DOMAIN_STATE_UNREADABLE"> {
  const refused = (message: string) =>
    ({ ok: false, causeCode: "DOMAIN_STATE_UNREADABLE", message }) as const;
  const { key, provenance } = preview;
  const snapshot = catalogue.readBytes(catalogue.sourcePath(key));
  if (snapshot.kind === "unreadable")
    return refused(
      `The Source snapshot of ${key.text} is unreadable: ${snapshot.reason}`,
    );
  if (snapshot.kind === "read") {
    const source = sourceFromBytes(provenance.sourceName, snapshot.bytes);
    if (source.ok && source.value.sha256 === provenance.sourceSha256)
      return { ok: true, source: source.value };
  }
  return refused(
    `The Source snapshot of ${key.text} cannot be read from user state, or its SHA-256 differs from the one recorded with the Preview. Restore the snapshot, or make a new Preview in a new Run with artifact make (leave out --run).`,
  );
}

export function pinnedFolderFor(
  catalogue: Catalogue,
  contentHash: string | undefined,
):
  | { readonly ok: true; readonly folder: string | undefined }
  | CauseRefused<"DOMAIN_STATE_UNREADABLE"> {
  if (contentHash === undefined) return { ok: true, folder: undefined };
  const place = catalogue.keepPlace(contentHash);
  if (place.kind === "unreadable")
    return {
      ok: false,
      causeCode: "DOMAIN_STATE_UNREADABLE",
      message: place.reason,
    };
  return {
    ok: true,
    folder: place.kind === "found" ? place.value.folder : undefined,
  };
}
