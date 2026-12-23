import builtInPack from "../../packs/audio-overview@1.json" with {
  type: "json",
};
import { parsePack, resolveSettings } from "../settings/rules.ts";
import type {
  KindSettings,
  Pack,
  Parsed,
  Profile,
  ResolvedSettings,
} from "../settings/rules.ts";

export const builtInPacks: readonly unknown[] = [builtInPack];

export function settingsFor(
  kind: KindSettings,
  packs: readonly unknown[],
  profile: Profile | null,
): Parsed<ResolvedSettings> {
  const parsed: Pack[] = [];
  for (const raw of packs) {
    const pack = parsePack(raw, kind);
    if (!pack.ok) return pack;
    parsed.push(pack.value);
  }
  return resolveSettings(kind, parsed, profile);
}
