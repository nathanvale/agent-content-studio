import { fieldOf, memeItemLists } from "../pack/rules.ts";
import type { MemeItemList, PackReference } from "../pack/rules.ts";
import { parseArchetype, plainArchetypeOf, resolveArchetype } from "./rules.ts";
import type { ResolvedArchetype } from "./rules.ts";

type ComposedPackEntry = {
  readonly reference: PackReference;
  readonly version: number;
  readonly sha256: string;
};

type ArchetypeItemSummary = {
  readonly list: MemeItemList;
  readonly key: string;
  readonly looksLike: string;
  readonly meaning: string;
  readonly hasImage: boolean;
};

type ArchetypeListing = {
  readonly name: string;
  readonly version: number;
  readonly about: string;
  readonly packs: readonly ComposedPackEntry[];
  readonly style: { readonly rules: string; readonly hasImage: true };
  readonly items: readonly ArchetypeItemSummary[];
};

type BrokenArchetype = {
  readonly name: string;
  readonly cause: string;
  readonly repair: string;
};

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function rawArchetypeNameOf(raw: unknown): string {
  const name = fieldOf(raw, "name");
  return typeof name === "string" && name.trim() !== "" ? name : "(unnamed)";
}

function summarizeArchetypeItems(
  composed: ResolvedArchetype,
): readonly ArchetypeItemSummary[] {
  const items: ArchetypeItemSummary[] = [];
  for (const list of memeItemLists) {
    const keys = [...composed.items[list].keys()].toSorted(compareText);
    for (const key of keys) {
      const entry = composed.items[list].get(key);
      if (entry !== undefined)
        items.push({
          list,
          key,
          looksLike: entry.item.looksLike,
          meaning: entry.item.meaning,
          hasImage: entry.item.image !== null,
        });
    }
  }
  return items;
}

export function inspectArchetypes(
  rawArchetypes: readonly unknown[],
  rawPacks: readonly unknown[],
): {
  readonly archetypes: readonly ArchetypeListing[];
  readonly broken: readonly BrokenArchetype[];
} {
  const archetypes: ArchetypeListing[] = [];
  const broken: BrokenArchetype[] = [];
  for (const raw of rawArchetypes) {
    const rawName = rawArchetypeNameOf(raw);
    if (plainArchetypeOf(rawName)) continue;
    const parsed = parseArchetype(raw);
    if (!parsed.ok) {
      broken.push({
        name: rawName,
        cause: parsed.cause,
        repair: parsed.repair,
      });
      continue;
    }
    const composed = resolveArchetype(parsed.value, rawPacks);
    if (!composed.ok) {
      broken.push({
        name: parsed.value.name,
        cause: composed.cause,
        repair: composed.repair,
      });
      continue;
    }
    archetypes.push({
      name: parsed.value.name,
      version: parsed.value.version,
      about: parsed.value.about,
      packs: composed.value.packs.map((pack) => ({
        reference: pack.reference,
        version: pack.version,
        sha256: pack.sha256,
      })),
      style: { rules: composed.value.style.rules, hasImage: true },
      items: summarizeArchetypeItems(composed.value),
    });
  }
  return {
    archetypes: archetypes.toSorted((left, right) =>
      compareText(left.name, right.name),
    ),
    broken: broken.toSorted((left, right) =>
      compareText(left.name, right.name),
    ),
  };
}
