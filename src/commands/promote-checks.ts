import type { ArtifactKey } from "../artifact/rules.ts";
import { artifactKinds, decidePromote } from "../artifact/rules.ts";
import type { KindEntry } from "../artifact/rules.ts";
import type { ResolvedSettings } from "../settings/rules.ts";
import { artifactIn } from "../catalogue/catalogue.ts";
import type { ArtifactRecord, Catalogue } from "../catalogue/catalogue.ts";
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
      | "DOMAIN_PICTURE_FINAL"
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
      causeCode: "DOMAIN_PICTURE_FINAL",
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
