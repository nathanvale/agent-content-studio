import { textLimit } from "../concept/rules.ts";
import type {
  Concept,
  MemeItem,
  ReferenceRole,
  ResolvedStyle,
} from "../concept/rules.ts";
import { checkCaptionsWithLenses } from "../joke/rules.ts";
import { memeItemLists } from "../pack/rules.ts";
import type { MemeItemList, PackReference } from "../pack/rules.ts";
import { memeImageSettings } from "../settings/rules.ts";
import type { ArchetypeRecord, ResolvedSettings } from "../settings/rules.ts";
import { byText, lensMissingRefusal } from "./rules.ts";
import type { ArchetypeRefused, ResolvedArchetype } from "./rules.ts";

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

export type LensCheckKind = "none" | "delivery" | "delivery-and-trick";

export type ResolvedMeme = {
  readonly settings: ResolvedSettings;
  readonly packEntries: readonly ComposedPackEntry[];
  readonly style: ResolvedStyle | null;
  readonly lensCheck: LensCheckKind;
  readonly offLimits: readonly string[];
  readonly items: readonly MemeItem[];
  readonly finishedPrompt: string;
  readonly plannedImages: readonly PlanImage[];
};

export const maxReferenceImages = 4;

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

function refuseAs(
  kind: ArchetypeRefused["kind"],
  cause: string,
  repair: string,
): ArchetypeRefused {
  return { ok: false, kind, cause, repair };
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

function resolvePlainMeme(
  concept: Concept,
): { readonly ok: true; readonly value: ResolvedMeme } | ArchetypeRefused {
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
      lensCheck: "none",
      offLimits: [],
      items: [],
      finishedPrompt: concept.scene,
      plannedImages: [],
    },
  };
}

function collectMemeLinesAndImages(
  composed: ResolvedArchetype,
  concept: Concept,
):
  | {
      readonly ok: true;
      readonly lines: readonly string[];
      readonly items: readonly MemeItem[];
      readonly plannedImages: readonly PlanImage[];
    }
  | ArchetypeRefused {
  const lines: string[] = [concept.scene];
  const plannedImages: PlanImage[] = [];
  if (composed.style !== null && composed.stylePack !== null) {
    plannedImages.push({
      role: "style",
      pack: composed.stylePack,
      owner: "style",
      file: composed.style.image.file,
      sha256: composed.style.image.sha256,
    });
    lines.push(`Style: ${composed.style.rules}. Image 1 shows this style.`);
  }
  const usedItems: MemeItem[] = [];
  const archetypeLabel = composed.archetypes.map((a) => a.name).join(", ");
  for (const list of memeItemLists) {
    const available = composed.items[list];
    const keys = [...new Set(concept.items[list])].toSorted(byText);
    for (const key of keys) {
      const found = available.get(key);
      if (found === undefined)
        return refuseAs(
          "item",
          `The ${archetypeLabel} Archetype has no ${list} item ${key}`,
          `Run archetype list to see the items ${archetypeLabel} provides, or update the Concept.`,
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
  return { ok: true, lines, items: usedItems, plannedImages };
}

export function sceneLimitFor(composed: ResolvedArchetype): number {
  const base = collectMemeLinesAndImages(composed, {
    caption: "",
    scene: "",
    size: "1024x1024",
    why: null,
    joke: null,
    answers: null,
    items: { characters: [], props: [], places: [] },
  });
  if (!base.ok) return textLimit;
  return Math.max(0, textLimit - base.lines.join("\n").length);
}

export function resolveMeme(
  composed: ResolvedArchetype | null,
  concept: Concept,
  rawArchetypes: readonly unknown[],
  rawPacks: readonly unknown[],
): { readonly ok: true; readonly value: ResolvedMeme } | ArchetypeRefused {
  if (composed === null) return resolvePlainMeme(concept);
  if (composed.lenses.trick !== null && composed.lenses.delivery === null)
    return lensMissingRefusal(
      `Pack ${composed.lenses.trick.pack} provides a trick Lens with no delivery Lens`,
      rawArchetypes,
      rawPacks,
    );
  const checkedJoke = checkCaptionsWithLenses(
    [concept.caption],
    concept.joke,
    composed.lenses,
  );
  if (!checkedJoke.ok)
    return refuseAs("joke", checkedJoke.cause, checkedJoke.repair);
  const collected = collectMemeLinesAndImages(composed, concept);
  if (!collected.ok) return collected;
  if (collected.plannedImages.length > maxReferenceImages)
    return refuseAs(
      "item",
      `The Plan needs ${String(collected.plannedImages.length)} reference images, and the limit is ${String(maxReferenceImages)}`,
      `Use fewer items with images in the Concept so at most ${String(maxReferenceImages)} reference images are needed, counting the style image.`,
    );
  const finishedPrompt = collected.lines.join("\n");
  if (finishedPrompt.length > textLimit)
    return refuseAs(
      "item",
      `The finished prompt is ${String(finishedPrompt.length)} characters, over the ${String(textLimit)} character limit`,
      `Shorten the Concept's scene or use fewer items so the finished prompt is at most ${String(textLimit)} characters.`,
    );
  const [firstArchetype, ...restArchetypes] = composed.archetypes;
  const archetypeRecords: readonly [ArchetypeRecord, ...ArchetypeRecord[]] = [
    { name: firstArchetype.name, version: firstArchetype.version },
    ...restArchetypes.map(({ name, version }) => ({ name, version })),
  ];
  return {
    ok: true,
    value: {
      settings: {
        archetypes: archetypeRecords,
        packs: composed.packs.map((pack) => ({
          reference: pack.reference,
          sha256: pack.sha256,
        })),
        profile: null,
        values: [],
      },
      packEntries: composed.packs.map((pack) => ({
        reference: pack.reference,
        version: pack.version,
        sha256: pack.sha256,
      })),
      style:
        composed.style === null
          ? null
          : {
              rules: composed.style.rules,
              imageSha256: composed.style.image.sha256,
            },
      lensCheck:
        composed.lenses.delivery === null
          ? "none"
          : composed.lenses.trick === null
            ? "delivery"
            : "delivery-and-trick",
      offLimits: composed.offLimits,
      items: collected.items,
      finishedPrompt,
      plannedImages: collected.plannedImages,
    },
  };
}
