import type { Lens } from "../lens/rules.ts";
import { RefusedPack, fieldOf, memeItemLists } from "../pack/rules.ts";
import type { MemeItemList, PackReference } from "../pack/rules.ts";
import {
  RefusedArchetype,
  byText,
  findArchetypeByName,
  parseArchetype,
  plainArchetypeOf,
  resolveArchetypes,
} from "./rules.ts";
import type { ResolvedArchetype } from "./rules.ts";

type ComposedPackEntry = {
  readonly reference: PackReference;
  readonly version: number;
  readonly sha256: string;
};

type ArchetypeLensSummary = {
  readonly slot: Lens["slot"];
  readonly pack: PackReference;
  readonly book: string;
  readonly author: string;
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
  readonly style: { readonly rules: string; readonly hasImage: true } | null;
  readonly lenses: readonly ArchetypeLensSummary[];
  readonly items: readonly ArchetypeItemSummary[];
};

type BrokenArchetype = {
  readonly name: string;
  readonly cause: string;
  readonly repair: string;
};

type BrokenPack = {
  readonly reference: string;
  readonly cause: string;
  readonly repair: string;
};

function brokenPacksIn(rawPacks: readonly unknown[]): readonly BrokenPack[] {
  return rawPacks.flatMap((raw) =>
    raw instanceof RefusedPack
      ? [
          {
            reference: raw.reference,
            cause: raw.refused.cause,
            repair: raw.refused.repair,
          },
        ]
      : [],
  );
}

const unnamedArchetype = "(unnamed)";

function rawArchetypeNameOf(raw: unknown): string {
  const name = fieldOf(raw, "name");
  return typeof name === "string" && name.trim() !== ""
    ? name
    : unnamedArchetype;
}

function splitByName(rawArchetypes: readonly unknown[]): {
  readonly single: readonly unknown[];
  readonly sharedNames: readonly BrokenArchetype[];
} {
  const names = rawArchetypes.map(rawArchetypeNameOf);
  const shared = new Set(
    names.filter(
      (name, index) =>
        name !== unnamedArchetype && names.indexOf(name) !== index,
    ),
  );
  return {
    single: rawArchetypes.filter((raw) => !shared.has(rawArchetypeNameOf(raw))),
    sharedNames: [...shared].flatMap((name) => {
      const found = findArchetypeByName(name, rawArchetypes);
      return found.ok
        ? []
        : [{ name, cause: found.cause, repair: found.repair }];
    }),
  };
}

export function archetypeItemsOf(
  composed: ResolvedArchetype,
): readonly ArchetypeItemSummary[] {
  const items: ArchetypeItemSummary[] = [];
  for (const list of memeItemLists) {
    const keys = [...composed.items[list].keys()].toSorted(byText);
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

function summarizeLenses(
  composed: ResolvedArchetype,
): readonly ArchetypeLensSummary[] {
  const lenses: ArchetypeLensSummary[] = [];
  if (composed.lenses.delivery !== null) {
    const { pack, lens } = composed.lenses.delivery;
    lenses.push({
      slot: lens.slot,
      pack,
      book: lens.source.book,
      author: lens.source.author,
    });
  }
  if (composed.lenses.trick !== null) {
    const { pack, lens } = composed.lenses.trick;
    lenses.push({
      slot: lens.slot,
      pack,
      book: lens.source.book,
      author: lens.source.author,
    });
  }
  return lenses;
}

export function inspectArchetypes(
  rawArchetypes: readonly unknown[],
  rawPacks: readonly unknown[],
): {
  readonly archetypes: readonly ArchetypeListing[];
  readonly broken: readonly BrokenArchetype[];
  readonly brokenPacks: readonly BrokenPack[];
} {
  const archetypes: ArchetypeListing[] = [];
  const { single, sharedNames } = splitByName(rawArchetypes);
  const broken: BrokenArchetype[] = [...sharedNames];
  for (const raw of single) {
    const rawName = rawArchetypeNameOf(raw);
    if (plainArchetypeOf(rawName) && !(raw instanceof RefusedArchetype))
      continue;
    const parsed = parseArchetype(raw);
    if (!parsed.ok) {
      broken.push({
        name: rawName,
        cause: parsed.cause,
        repair: parsed.repair,
      });
      continue;
    }
    const composed = resolveArchetypes([parsed.value], rawPacks);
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
      style:
        composed.value.style === null
          ? null
          : { rules: composed.value.style.rules, hasImage: true },
      lenses: summarizeLenses(composed.value),
      items: archetypeItemsOf(composed.value),
    });
  }
  return {
    archetypes: archetypes.toSorted((left, right) =>
      byText(left.name, right.name),
    ),
    broken: broken.toSorted((left, right) => byText(left.name, right.name)),
    brokenPacks: brokenPacksIn(rawPacks),
  };
}
