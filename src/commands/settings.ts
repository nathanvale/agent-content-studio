import beachInkArchetype from "../../archetypes/beach-ink@1.json" with {
  type: "json",
};
import beachPaperArchetype from "../../archetypes/beach-paper@1.json" with {
  type: "json",
};
import dryPunArchetype from "../../archetypes/dry-pun@1.json" with {
  type: "json",
};
import dryWitArchetype from "../../archetypes/dry-wit@1.json" with {
  type: "json",
};
import audioOverviewPack from "../../packs/audio-overview@1.json" with {
  type: "json",
};
import beachDayPack from "../../packs/beach-day@1.json" with { type: "json" };
import dryWitPack from "../../packs/dry-wit@1.json" with { type: "json" };
import inkStylePack from "../../packs/ink-style@1.json" with { type: "json" };
import paperStylePack from "../../packs/paper-style@1.json" with {
  type: "json",
};
import punPack from "../../packs/pun@1.json" with { type: "json" };
import { findRawPack } from "../pack/rules.ts";
import type { Parsed } from "../pack/rules.ts";
import { parsePack, resolveSettings } from "../settings/rules.ts";
import type {
  KindSettings,
  Pack,
  Profile,
  ResolvedSettings,
} from "../settings/rules.ts";

export const builtInPacks: readonly unknown[] = [
  audioOverviewPack,
  inkStylePack,
  paperStylePack,
  beachDayPack,
  dryWitPack,
  punPack,
];

export const builtInArchetypes: readonly unknown[] = [
  beachInkArchetype,
  beachPaperArchetype,
  dryWitArchetype,
  dryPunArchetype,
];

export function settingsFor(
  kind: KindSettings,
  packs: readonly unknown[],
  profile: Profile | null,
): Parsed<ResolvedSettings> {
  const parsed: Pack[] = [];
  for (const reference of [...new Set(kind.packReferences)].toSorted()) {
    const raw = findRawPack(reference, packs, kind.archetype);
    if (!raw.ok) return raw;
    const pack = parsePack(raw.value, kind);
    if (!pack.ok) return pack;
    parsed.push(pack.value);
  }
  return resolveSettings(kind, parsed, profile);
}
