import {
  ArtifactKey,
  RunKey,
  artifactKinds,
  decidePromote,
} from "../artifact/rules.ts";
import type { KindEntry } from "../artifact/rules.ts";
import type { ResolvedSettings } from "../settings/rules.ts";
import type {
  AudioOverviewRecord,
  MemeImageRecord,
} from "../catalogue/artifact-record.ts";
import { artifactIn } from "../catalogue/catalogue.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import type { Source } from "../catalogue/source.ts";
import { sourceFromBytes } from "../catalogue/source.ts";
import type { CauseRefused } from "./preflight.ts";
import { settingsFor } from "./settings.ts";

type FoundPreview =
  | {
      readonly ok: true;
      readonly key: ArtifactKey;
      readonly preview: AudioOverviewRecord | MemeImageRecord;
      readonly settings: ResolvedSettings;
    }
  | CauseRefused<
      | "DOMAIN_ARTIFACT_UNKNOWN"
      | "DOMAIN_ARTIFACT_NOT_PREVIEW"
      | "DOMAIN_IMAGE_FINAL"
      | "DOMAIN_STATE_UNREADABLE"
      | "DOMAIN_PACK_UNREADABLE"
    >;

function removedArtifactRefusal(
  catalogue: Catalogue,
  rawId: string,
): CauseRefused<"DOMAIN_ARTIFACT_UNKNOWN"> | null {
  const key = ArtifactKey.parse(rawId);
  if (!key.ok || !key.value.text.startsWith("art-")) return null;
  const run = RunKey.parse(key.value.text.slice("art-".length));
  if (!run.ok || catalogue.artifact(key.value).kind !== "missing") return null;
  const record = catalogue.run(run.value);
  return record.kind === "found" && record.value.kind === "left"
    ? {
        ok: false,
        causeCode: "DOMAIN_ARTIFACT_UNKNOWN",
        message: `Artifact ${key.value.text} belongs to meme Run ${run.value.text}, which was removed.`,
      }
    : null;
}

export function findPreview(
  catalogue: Catalogue,
  packs: readonly unknown[],
  rawId: string,
): FoundPreview {
  const found = artifactIn(catalogue, rawId);
  if (!found.ok) return removedArtifactRefusal(catalogue, rawId) ?? found;
  const { artifact } = found;
  if (artifact.kind === "infographic")
    return {
      ok: false,
      causeCode: "DOMAIN_ARTIFACT_NOT_PREVIEW",
      message: `${artifact.key.text} is an infographic, and this version cannot approve one yet. The picture stays where it is.`,
    };
  const { becomesFinal, settings: kindSettings }: KindEntry =
    artifactKinds[artifact.kind];
  if (artifact.stage === "final" && becomesFinal === "as-it-is")
    return {
      ok: false,
      causeCode: "DOMAIN_IMAGE_FINAL",
      message: `${artifact.key.text} is already final, and a final Artifact never changes.`,
    };
  const decided = decidePromote(artifact.stage);
  if (!decided.ok)
    return {
      ok: false,
      causeCode: "DOMAIN_ARTIFACT_NOT_PREVIEW",
      message: `${decided.cause}. ${decided.repair}`,
    };
  const settings =
    becomesFinal === "as-it-is"
      ? ({ ok: true, value: artifact.provenance.settings } as const)
      : settingsFor(kindSettings, packs, null);
  if (!settings.ok)
    return {
      ok: false,
      causeCode: "DOMAIN_PACK_UNREADABLE",
      message: `${settings.cause}. ${settings.repair}`,
    };
  return {
    ok: true,
    key: artifact.key,
    preview: artifact,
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
