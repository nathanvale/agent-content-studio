import { composeLenses } from "../lens/rules.ts";
import type { ComposedLenses } from "../lens/rules.ts";
import {
  fieldOf,
  findRawPack,
  parseMemePack,
  parsePackIdentity,
  parsePackReference,
  plainTextOf,
  unknownFieldOf,
} from "../pack/rules.ts";
import type {
  MemeItemList,
  MemePack,
  MemePackItem,
  MemePackStyle,
  PackReference,
  Parsed,
  Refused,
} from "../pack/rules.ts";

export type Archetype = {
  readonly name: string;
  readonly version: number;
  readonly about: string;
  readonly packs: readonly PackReference[];
};

export type ResolvedArchetype = {
  readonly archetypes: readonly [Archetype, ...Archetype[]];
  readonly packs: readonly MemePack[];
  readonly style: MemePackStyle | null;
  readonly stylePack: PackReference | null;
  readonly lenses: ComposedLenses;
  readonly offLimits: readonly string[];
  readonly items: Readonly<
    Record<
      MemeItemList,
      ReadonlyMap<
        string,
        { readonly pack: PackReference; readonly item: MemePackItem }
      >
    >
  >;
};

export type ArchetypeRefused = Refused & {
  readonly kind: "archetype" | "pack" | "item" | "joke";
};

const archetypeFields = ["name", "version", "about", "packs"];
const plainArchetypes = ["audio-overview", "meme-image"] as const;
const maxAboutLength = 200;

export function byText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function refuse(cause: string, repair: string): Refused {
  return { ok: false, cause, repair };
}

function refuseAs(
  kind: ArchetypeRefused["kind"],
  cause: string,
  repair: string,
): ArchetypeRefused {
  return { ok: false, kind, cause, repair };
}

export function plainArchetypeOf(name: string): boolean {
  return plainArchetypes.some((plain) => plain === name);
}

export class RefusedArchetype {
  readonly name: string;
  readonly refused: Refused;
  constructor(name: string, refused: Refused) {
    this.name = name;
    this.refused = refused;
  }
}

export function parseArchetype(raw: unknown): Parsed<Archetype> {
  if (raw instanceof RefusedArchetype) return raw.refused;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return refuse(
      "The Archetype is not one JSON object",
      'Write the Archetype as a JSON object with "name", "version", "about" and "packs".',
    );
  const unknown = unknownFieldOf(raw, archetypeFields);
  if (unknown !== undefined)
    return refuse(
      `The Archetype has unknown field ${JSON.stringify(unknown)}`,
      `Keep only ${archetypeFields.join(", ")} in the Archetype.`,
    );
  const identity = parsePackIdentity(raw, "Archetype");
  if (!identity.ok) return identity;
  const { name, version } = identity.value;
  const about = plainTextOf(fieldOf(raw, "about"), maxAboutLength);
  if (about === undefined)
    return refuse(
      `Archetype ${name} about must be 1 to ${String(maxAboutLength)} characters on one line with no control characters`,
      `Rewrite "about" in Archetype ${name} as one line of 1 to ${String(maxAboutLength)} characters.`,
    );
  const rawPacks = fieldOf(raw, "packs");
  if (!Array.isArray(rawPacks))
    return refuse(
      `Archetype ${name} packs is not a list`,
      `Give Archetype ${name} a "packs" array of Pack references.`,
    );
  const packs: PackReference[] = [];
  for (const entry of rawPacks) {
    const reference = parsePackReference(entry);
    if (reference === undefined)
      return refuse(
        `Archetype ${name} names invalid Pack reference ${JSON.stringify(entry)}`,
        `Use Pack references in the form name@version inside Archetype ${name}.`,
      );
    packs.push(reference);
  }
  return { ok: true, value: { name, version, about, packs } };
}

function sameStyle(left: MemePackStyle, right: MemePackStyle): boolean {
  return left.rules === right.rules && left.image.sha256 === right.image.sha256;
}

function sameItem(left: MemePackItem, right: MemePackItem): boolean {
  return (
    left.looksLike === right.looksLike &&
    left.meaning === right.meaning &&
    (left.image?.sha256 ?? null) === (right.image?.sha256 ?? null)
  );
}

function composeStyle(
  archetypes: readonly Archetype[],
  packs: readonly MemePack[],
  lenses: ComposedLenses,
):
  | {
      readonly ok: true;
      readonly style: MemePackStyle | null;
      readonly pack: PackReference | null;
    }
  | ArchetypeRefused {
  const withStyle: {
    readonly reference: PackReference;
    readonly style: MemePackStyle;
  }[] = [];
  for (const pack of packs) {
    if (pack.style !== null)
      withStyle.push({ reference: pack.reference, style: pack.style });
  }
  const first = withStyle[0];
  if (first === undefined) {
    if (lenses.delivery !== null || lenses.trick !== null)
      return { ok: true, style: null, pack: null };
    const names = archetypes.map((entry) => entry.name).join(", ");
    return refuseAs(
      "archetype",
      archetypes.length === 1
        ? `The ${names} Archetype has no style`
        : `The chosen Archetypes (${names}) have no style`,
      `Add a style Pack or a Lens Pack to ${names}.`,
    );
  }
  for (const other of withStyle.slice(1)) {
    if (!sameStyle(first.style, other.style))
      return refuseAs(
        "pack",
        `Packs ${first.reference} and ${other.reference} disagree on style`,
        "Keep one style Pack across the chosen Archetypes, or make both Packs give the same style.",
      );
  }
  return { ok: true, style: first.style, pack: first.reference };
}

function composeItemList(
  packs: readonly MemePack[],
  list: MemeItemList,
):
  | {
      readonly ok: true;
      readonly map: ReadonlyMap<
        string,
        { readonly pack: PackReference; readonly item: MemePackItem }
      >;
    }
  | ArchetypeRefused {
  const merged = new Map<
    string,
    { readonly pack: PackReference; readonly item: MemePackItem }
  >();
  for (const pack of packs) {
    const entries = Object.entries(pack[list]).toSorted(([a], [b]) =>
      byText(a, b),
    );
    for (const [key, item] of entries) {
      const existing = merged.get(key);
      if (existing === undefined) {
        merged.set(key, { pack: pack.reference, item });
      } else if (!sameItem(existing.item, item)) {
        return refuseAs(
          "pack",
          `Packs ${existing.pack} and ${pack.reference} give one Merge key in ${list} two different items`,
          "Give the items different Merge keys, or make both Packs give the same item.",
        );
      }
    }
  }
  return { ok: true, map: merged };
}

function dedupeArchetypes(
  archetypes: readonly [Archetype, ...Archetype[]],
): readonly [Archetype, ...Archetype[]] {
  const byName = new Map<string, Archetype>();
  for (const entry of archetypes) {
    if (!byName.has(entry.name)) byName.set(entry.name, entry);
  }
  const sorted = [...byName.values()].toSorted((a, b) =>
    byText(a.name, b.name),
  );
  const [first, ...rest] = sorted;
  return first === undefined ? archetypes : [first, ...rest];
}

function loadMemePacks(
  uniqueArchetypes: readonly [Archetype, ...Archetype[]],
  rawPacks: readonly unknown[],
):
  | { readonly ok: true; readonly packs: readonly MemePack[] }
  | ArchetypeRefused {
  const packOwners = new Map<PackReference, string>();
  for (const archetype of uniqueArchetypes) {
    for (const reference of archetype.packs) {
      if (!packOwners.has(reference)) packOwners.set(reference, archetype.name);
    }
  }
  const uniqueReferences = [...packOwners.keys()].toSorted(byText);
  const parsedPacks: MemePack[] = [];
  for (const reference of uniqueReferences) {
    const owner = packOwners.get(reference) ?? uniqueArchetypes[0].name;
    const rawPack = findRawPack(reference, rawPacks, owner);
    if (!rawPack.ok) return refuseAs("pack", rawPack.cause, rawPack.repair);
    const parsed = parseMemePack(rawPack.value);
    if (!parsed.ok) return refuseAs("pack", parsed.cause, parsed.repair);
    parsedPacks.push(parsed.value);
  }
  return { ok: true, packs: parsedPacks };
}

export function resolveArchetypes(
  archetypes: readonly [Archetype, ...Archetype[]],
  rawPacks: readonly unknown[],
): { readonly ok: true; readonly value: ResolvedArchetype } | ArchetypeRefused {
  const uniqueArchetypes = dedupeArchetypes(archetypes);
  const loaded = loadMemePacks(uniqueArchetypes, rawPacks);
  if (!loaded.ok) return loaded;
  const lenses = composeLenses(loaded.packs);
  if (!lenses.ok) return refuseAs("pack", lenses.cause, lenses.repair);
  const style = composeStyle(uniqueArchetypes, loaded.packs, lenses.value);
  if (!style.ok) return style;
  const characters = composeItemList(loaded.packs, "characters");
  if (!characters.ok) return characters;
  const props = composeItemList(loaded.packs, "props");
  if (!props.ok) return props;
  const places = composeItemList(loaded.packs, "places");
  if (!places.ok) return places;
  return {
    ok: true,
    value: {
      archetypes: uniqueArchetypes,
      packs: loaded.packs,
      style: style.style,
      stylePack: style.pack,
      lenses: lenses.value,
      offLimits: loaded.packs.flatMap((pack) => pack.offLimits),
      items: {
        characters: characters.map,
        props: props.map,
        places: places.map,
      },
    },
  };
}

function matchingArchetypesIn(
  rawArchetypes: readonly unknown[],
  rawPacks: readonly unknown[],
  keep: (resolved: ResolvedArchetype) => boolean,
): readonly string[] {
  const names: string[] = [];
  for (const raw of rawArchetypes) {
    const parsed = parseArchetype(raw);
    if (!parsed.ok || plainArchetypeOf(parsed.value.name)) continue;
    const resolved = resolveArchetypes([parsed.value], rawPacks);
    if (resolved.ok && keep(resolved.value)) names.push(parsed.value.name);
  }
  return [...new Set(names)].toSorted(byText);
}

function deliveryArchetypesIn(
  rawArchetypes: readonly unknown[],
  rawPacks: readonly unknown[],
): readonly string[] {
  return matchingArchetypesIn(
    rawArchetypes,
    rawPacks,
    (resolved) => resolved.lenses.delivery !== null,
  );
}

export function lensMissingRefusal(
  reason: string,
  rawArchetypes: readonly unknown[],
  rawPacks: readonly unknown[],
): ArchetypeRefused {
  const available = deliveryArchetypesIn(rawArchetypes, rawPacks);
  const listText = available.length > 0 ? available.join(", ") : "none";
  return refuseAs(
    "archetype",
    `${reason}. Archetypes with a delivery Lens: ${listText}`,
    `Add --archetype with one of ${listText}.`,
  );
}

export function styleArchetypesIn(
  rawArchetypes: readonly unknown[],
  rawPacks: readonly unknown[],
): readonly string[] {
  return matchingArchetypesIn(
    rawArchetypes,
    rawPacks,
    (resolved) => resolved.style !== null,
  );
}

function archetypeNamesIn(
  rawArchetypes: readonly unknown[],
): readonly string[] {
  const names: string[] = [];
  for (const raw of rawArchetypes) {
    const parsed = parseArchetype(raw);
    if (parsed.ok && !plainArchetypeOf(parsed.value.name))
      names.push(parsed.value.name);
  }
  return [...new Set(names)].toSorted(byText);
}

export type ArchetypeFindKind = "optional" | "required";

export function findArchetypeByName(
  name: string,
  rawArchetypes: readonly unknown[],
  kind: ArchetypeFindKind = "optional",
): { readonly ok: true; readonly value: Archetype } | ArchetypeRefused {
  const available = archetypeNamesIn(rawArchetypes);
  const listText = available.length > 0 ? available.join(", ") : "none";
  if (plainArchetypeOf(name))
    return refuseAs(
      "archetype",
      `The ${name} Archetype is a Plain Archetype and cannot be passed to --archetype`,
      kind === "required"
        ? `Pass --archetype with one of ${listText}.`
        : "Leave --archetype out to use the Plain Archetype, or pass one of the built-in Archetypes.",
    );
  const matches = rawArchetypes.filter((raw) => fieldOf(raw, "name") === name);
  if (matches.length === 0) {
    return refuseAs(
      "archetype",
      `Unknown Archetype ${JSON.stringify(name)}. Available Archetypes: ${listText}`,
      kind === "required"
        ? `Pass --archetype with one of ${listText}.`
        : `Pass --archetype with one of ${listText}, or leave --archetype out.`,
    );
  }
  if (matches.length > 1)
    return refuseAs(
      "archetype",
      `Two loaded Archetypes have the name ${name}`,
      "Keep one of them.",
    );
  const parsed = parseArchetype(matches[0]);
  return parsed.ok
    ? parsed
    : refuseAs("archetype", parsed.cause, parsed.repair);
}
