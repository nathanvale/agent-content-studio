import { textLimit } from "../concept/rules.ts";
import type {
  Concept,
  MemeItem,
  ReferenceRole,
  ResolvedStyle,
} from "../concept/rules.ts";
import {
  fieldOf,
  findRawPack,
  memeItemLists,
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
import { memeImageSettings } from "../settings/rules.ts";
import type { ResolvedSettings } from "../settings/rules.ts";

type Archetype = {
  readonly name: string;
  readonly version: number;
  readonly about: string;
  readonly packs: readonly PackReference[];
};

export type PlanImage = {
  readonly role: ReferenceRole;
  readonly pack: PackReference;
  readonly owner: string;
  readonly file: string;
  readonly sha256: string;
};

type ComposedPackEntry = {
  readonly reference: PackReference;
  readonly version: number;
  readonly sha256: string;
};

export type ResolvedArchetype = {
  readonly archetype: Archetype;
  readonly packs: readonly MemePack[];
  readonly style: MemePackStyle;
  readonly stylePack: PackReference;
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

export type ResolvedMeme = {
  readonly settings: ResolvedSettings;
  readonly packEntries: readonly ComposedPackEntry[];
  readonly style: ResolvedStyle | null;
  readonly items: readonly MemeItem[];
  readonly finishedPrompt: string;
  readonly plannedImages: readonly PlanImage[];
};

export type ArchetypeRefused = Refused & {
  readonly kind: "archetype" | "pack" | "item";
};

const archetypeFields = ["name", "version", "about", "packs"];
const plainArchetypes = ["audio-overview", "meme-image"] as const;
const maxAboutLength = 200;
const maxReferenceImages = 4;

const listRole: Readonly<Record<MemeItemList, ReferenceRole>> = {
  characters: "character",
  props: "prop",
  places: "place",
};

const listLabel: Readonly<Record<MemeItemList, string>> = {
  characters: "Character",
  props: "Prop",
  places: "Place",
};

function compareText(left: string, right: string): number {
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

export function parseArchetype(raw: unknown): Parsed<Archetype> {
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
  archetype: Archetype,
  packs: readonly MemePack[],
):
  | {
      readonly ok: true;
      readonly style: MemePackStyle;
      readonly pack: PackReference;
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
  if (first === undefined)
    return refuseAs(
      "archetype",
      `The ${archetype.name} Archetype has no style`,
      `Add a style Pack to the ${archetype.name} Archetype.`,
    );
  for (const other of withStyle.slice(1)) {
    if (!sameStyle(first.style, other.style))
      return refuseAs(
        "pack",
        `Packs ${first.reference} and ${other.reference} disagree on style`,
        `Keep one style Pack in the ${archetype.name} Archetype, or make both Packs give the same style.`,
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
      compareText(a, b),
    );
    for (const [key, item] of entries) {
      const existing = merged.get(key);
      if (existing === undefined) {
        merged.set(key, { pack: pack.reference, item });
      } else if (!sameItem(existing.item, item)) {
        return refuseAs(
          "pack",
          `Packs ${existing.pack} and ${pack.reference} disagree on ${list} item ${key}`,
          `Give the items different Merge keys, or make both Packs agree on ${key}.`,
        );
      }
    }
  }
  return { ok: true, map: merged };
}

export function resolveArchetype(
  archetype: Archetype,
  rawPacks: readonly unknown[],
): { readonly ok: true; readonly value: ResolvedArchetype } | ArchetypeRefused {
  const uniqueReferences = [...new Set(archetype.packs)].toSorted(compareText);
  const parsedPacks: MemePack[] = [];
  for (const reference of uniqueReferences) {
    const rawPack = findRawPack(reference, rawPacks, archetype.name);
    if (!rawPack.ok) return refuseAs("pack", rawPack.cause, rawPack.repair);
    const parsed = parseMemePack(rawPack.value);
    if (!parsed.ok) return refuseAs("pack", parsed.cause, parsed.repair);
    parsedPacks.push(parsed.value);
  }
  const style = composeStyle(archetype, parsedPacks);
  if (!style.ok) return style;
  const characters = composeItemList(parsedPacks, "characters");
  if (!characters.ok) return characters;
  const props = composeItemList(parsedPacks, "props");
  if (!props.ok) return props;
  const places = composeItemList(parsedPacks, "places");
  if (!places.ok) return places;
  return {
    ok: true,
    value: {
      archetype,
      packs: parsedPacks,
      style: style.style,
      stylePack: style.pack,
      items: {
        characters: characters.map,
        props: props.map,
        places: places.map,
      },
    },
  };
}

function firstNamedItem(
  concept: Concept,
): { readonly list: MemeItemList; readonly key: string } | undefined {
  for (const list of memeItemLists) {
    const first = concept.items[list][0];
    if (first !== undefined) return { list, key: first };
  }
  return undefined;
}

export function resolveMeme(
  composed: ResolvedArchetype | null,
  concept: Concept,
): { readonly ok: true; readonly value: ResolvedMeme } | ArchetypeRefused {
  if (composed === null) {
    const named = firstNamedItem(concept);
    if (named !== undefined)
      return refuseAs(
        "item",
        `The Concept names ${named.list} item ${named.key}, and no Archetype was picked`,
        `Pass --archetype with an Archetype that defines ${named.key}, or remove items from the Concept.`,
      );
    return {
      ok: true,
      value: {
        settings: {
          archetypes: [
            {
              name: memeImageSettings.archetype,
              version: memeImageSettings.archetypeVersion,
            },
          ],
          packs: [],
          profile: null,
          values: [],
        },
        packEntries: [],
        style: null,
        items: [],
        finishedPrompt: concept.scene,
        plannedImages: [],
      },
    };
  }
  const lines: string[] = [concept.scene];
  const plannedImages: PlanImage[] = [
    {
      role: "style",
      pack: composed.stylePack,
      owner: "style",
      file: composed.style.image.file,
      sha256: composed.style.image.sha256,
    },
  ];
  lines.push(`Style: ${composed.style.rules}. Image 1 shows this style.`);
  const usedItems: MemeItem[] = [];
  for (const list of memeItemLists) {
    const available = composed.items[list];
    const keys = [...new Set(concept.items[list])].toSorted(compareText);
    for (const key of keys) {
      const found = available.get(key);
      if (found === undefined)
        return refuseAs(
          "item",
          `The ${composed.archetype.name} Archetype has no ${list} item ${key}`,
          `Run archetype list to see the items ${composed.archetype.name} provides, or update the Concept.`,
        );
      usedItems.push({ list, key, looksLike: found.item.looksLike });
      if (found.item.image !== null) {
        plannedImages.push({
          role: listRole[list],
          pack: found.pack,
          owner: `${list} item ${key}`,
          file: found.item.image.file,
          sha256: found.item.image.sha256,
        });
        lines.push(
          `${listLabel[list]}: ${found.item.looksLike}. Image ${String(plannedImages.length)} shows it.`,
        );
      } else {
        lines.push(`${listLabel[list]}: ${found.item.looksLike}.`);
      }
    }
  }
  if (plannedImages.length > maxReferenceImages)
    return refuseAs(
      "item",
      `The Plan needs ${String(plannedImages.length)} reference images, and the limit is ${String(maxReferenceImages)}`,
      `Use fewer items with images in the Concept so at most ${String(maxReferenceImages)} reference images are needed, counting the style image.`,
    );
  const finishedPrompt = lines.join("\n");
  if (finishedPrompt.length > textLimit)
    return refuseAs(
      "item",
      `The finished prompt is ${String(finishedPrompt.length)} characters, over the ${String(textLimit)} character limit`,
      `Shorten the Concept's scene or use fewer items so the finished prompt is at most ${String(textLimit)} characters.`,
    );
  const packEntries = composed.packs.map((pack) => ({
    reference: pack.reference,
    version: pack.version,
    sha256: pack.sha256,
  }));
  return {
    ok: true,
    value: {
      settings: {
        archetypes: [
          {
            name: composed.archetype.name,
            version: composed.archetype.version,
          },
        ],
        packs: composed.packs.map((pack) => ({
          reference: pack.reference,
          sha256: pack.sha256,
        })),
        profile: null,
        values: [],
      },
      packEntries,
      style: {
        rules: composed.style.rules,
        imageSha256: composed.style.image.sha256,
      },
      items: usedItems,
      finishedPrompt,
      plannedImages,
    },
  };
}

export function archetypeNamesIn(
  rawArchetypes: readonly unknown[],
): readonly string[] {
  const names: string[] = [];
  for (const raw of rawArchetypes) {
    const parsed = parseArchetype(raw);
    if (parsed.ok && !plainArchetypeOf(parsed.value.name))
      names.push(parsed.value.name);
  }
  return [...new Set(names)].toSorted(compareText);
}

export function findArchetypeByName(
  name: string,
  rawArchetypes: readonly unknown[],
): { readonly ok: true; readonly value: Archetype } | ArchetypeRefused {
  if (plainArchetypeOf(name))
    return refuseAs(
      "archetype",
      `The ${name} Archetype is a Plain Archetype and cannot be passed to --archetype`,
      "Leave --archetype out to use the Plain Archetype, or pass one of the built-in Archetypes.",
    );
  const matches = rawArchetypes.filter((raw) => fieldOf(raw, "name") === name);
  if (matches.length === 0) {
    const available = archetypeNamesIn(rawArchetypes);
    const listText = available.length > 0 ? available.join(", ") : "none";
    return refuseAs(
      "archetype",
      `Unknown Archetype ${JSON.stringify(name)}. Available Archetypes: ${listText}`,
      `Pass --archetype with one of ${listText}, or leave --archetype out.`,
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
