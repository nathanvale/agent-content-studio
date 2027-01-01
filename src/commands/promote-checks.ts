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
  InfographicArtifact,
  MemeImageRecord,
} from "../catalogue/artifact-record.ts";
import { artifactIn } from "../catalogue/catalogue.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import type { Source } from "../catalogue/source.ts";
import { sourceFromBytes } from "../catalogue/source.ts";
import { infographicEndingText } from "./infographic-ending.ts";
import type { CauseRefused } from "./preflight.ts";
import { settingsFor } from "./settings.ts";

export type FoundPreview =
  | {
      readonly ok: true;
      readonly kind: "infographic";
      readonly key: ArtifactKey;
      readonly preview: InfographicArtifact;
      readonly settings: InfographicArtifact["provenance"]["settings"];
    }
  | {
      readonly ok: true;
      readonly kind: "from-packs";
      readonly key: ArtifactKey;
      readonly preview: AudioOverviewRecord | MemeImageRecord;
      readonly settings: ResolvedSettings;
    };

type CheckedPreview =
  | FoundPreview
  | CauseRefused<
      | "DOMAIN_ARTIFACT_UNKNOWN"
      | "DOMAIN_ARTIFACT_NOT_PREVIEW"
      | "DOMAIN_IMAGE_FINAL"
      | "DOMAIN_INFOGRAPHIC_FINAL"
      | "DOMAIN_STATE_UNREADABLE"
      | "DOMAIN_PACK_UNREADABLE"
      | "DOMAIN_DESCRIPTION_REFUSED"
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
  description: string | undefined,
): CheckedPreview {
  const found = artifactIn(catalogue, rawId);
  if (!found.ok) return removedArtifactRefusal(catalogue, rawId) ?? found;
  const { artifact } = found;
  if (artifact.kind === "infographic" && artifact.stage === "final")
    return {
      ok: false,
      causeCode: "DOMAIN_INFOGRAPHIC_FINAL",
      message: infographicEndingText(
        {
          name: artifact.provenance.keyMessage,
          picture: catalogue.imagePath(artifact.key, "final"),
          studio: artifact.provenance.studio,
        },
        { kind: "kept", note: "" },
      ),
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
  const { key } = artifact;
  if (artifact.kind === "infographic")
    return {
      ok: true,
      kind: "infographic",
      key,
      preview: artifact,
      settings: artifact.provenance.settings,
    };
  if (description !== undefined)
    return {
      ok: false,
      causeCode: "DOMAIN_DESCRIPTION_REFUSED",
      message: `${key.text} is not an infographic, and only an infographic takes --description. Run the command again without it.`,
    };
  const settings =
    artifact.kind === "meme-image"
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
    kind: "from-packs",
    key,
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
