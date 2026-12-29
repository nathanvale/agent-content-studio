import { textLimit } from "../concept/rules.ts";
import { jokeBriefFields } from "../joke/rules.ts";
import { warmthRule } from "../lens/rules.ts";
import type { Lens, LensEntry } from "../lens/rules.ts";
import type { OffLimitsBriefState } from "../off-limits/rules.ts";
import type { PackReference } from "../pack/rules.ts";
import type { BriefReactions } from "../reaction/rules.ts";
import { maxReferenceImages, sceneLimitFor } from "./compose.ts";
import { archetypeItemsOf } from "./list.ts";
import { lensMissingRefusal } from "./rules.ts";
import type { ArchetypeRefused, ResolvedArchetype } from "./rules.ts";

type ConceptFieldShape = {
  readonly field: string;
  readonly required: boolean;
  readonly limits: string;
  readonly meaning: string;
};

type JokeBrief = {
  readonly archetypes: readonly {
    readonly name: string;
    readonly version: number;
    readonly about: string;
  }[];
  readonly packs: readonly {
    readonly reference: PackReference;
    readonly version: number;
    readonly sha256: string;
  }[];
  readonly lenses: readonly LensEntry<Lens>[];
  readonly avoid: readonly string[];
  readonly wordLimit: number;
  readonly constraint: string | null;
  readonly items: ReturnType<typeof archetypeItemsOf>;
  readonly warmthRule: string;
  readonly offLimits: OffLimitsBriefState;
  readonly reactions: BriefReactions;
  readonly conceptCount: 3;
  readonly writeInstructions: string;
  readonly planInstructions: string;
  readonly coldRead: string;
  readonly conceptShape: readonly ConceptFieldShape[];
};

function conceptShapeFor(
  wordLimit: number,
  sceneLimit: number,
  hasTrick: boolean,
): readonly ConceptFieldShape[] {
  return [
    {
      field: "caption",
      required: true,
      limits: `1 to ${String(textLimit)} characters; at most ${String(wordLimit)} words`,
      meaning: "The text shown with the picture.",
    },
    {
      field: "scene",
      required: true,
      limits: `1 to ${String(sceneLimit)} characters with this set's style and no items; the finished prompt (the scene plus the style and each used item's looks like line) is at most ${textLimit.toLocaleString("en-US")} characters`,
      meaning: "What the picture shows.",
    },
    {
      field: "size",
      required: true,
      limits: "one of 1024x1024, 1024x1536, 1536x1024",
      meaning: "The picture size in pixels.",
    },
    {
      field: "items",
      required: false,
      limits: `optional object with characters, props and places lists of Merge keys from this Joke brief; a meme uses at most ${String(maxReferenceImages)} reference images, counting the style image`,
      meaning: "Named Pack items to include in the picture.",
    },
    ...jokeBriefFields(hasTrick),
    {
      field: "why",
      required: false,
      limits: `1 to ${String(textLimit)} characters; kept and never sent`,
      meaning: "Optional extra note for the person reviewing the Concept.",
    },
    {
      field: "new",
      required: false,
      limits:
        "true only (omit when not new); kept and never sent; required on at least one Concept when planning 2 or 3",
      meaning: "Marks a Concept that tries something new.",
    },
  ];
}

export function buildJokeBrief(
  composed: ResolvedArchetype,
  rawArchetypes: readonly unknown[],
  rawPacks: readonly unknown[],
  offLimits: OffLimitsBriefState,
  reactions: BriefReactions,
): { readonly ok: true; readonly value: JokeBrief } | ArchetypeRefused {
  const { delivery, trick } = composed.lenses;
  if (delivery === null)
    return lensMissingRefusal(
      "The chosen Archetypes have no delivery Lens",
      rawArchetypes,
      rawPacks,
    );
  const lenses: LensEntry<Lens>[] = [delivery];
  if (trick !== null) lenses.push(trick);
  const avoid = [
    ...new Set([
      ...delivery.lens.avoid,
      ...(trick === null ? [] : trick.lens.avoid),
    ]),
  ];
  return {
    ok: true,
    value: {
      archetypes: composed.archetypes.map(({ name, version, about }) => ({
        name,
        version,
        about,
      })),
      packs: composed.packs.map(({ reference, version, sha256 }) => ({
        reference,
        version,
        sha256,
      })),
      lenses,
      avoid,
      wordLimit: delivery.lens.wordLimit,
      constraint: trick?.lens.constraint ?? null,
      items: archetypeItemsOf(composed),
      warmthRule,
      offLimits,
      reactions,
      conceptCount: 3,
      writeInstructions:
        'Write 3 Concepts, each in its own JSON file. At least one must try something new with "new": true.',
      planInstructions:
        "Pass every Concept file to one meme make plan command (repeat --concept for each file, up to 3).",
      coldRead:
        "Show a fresh reader only the caption and the scene and ask what the joke is. Treat a miss as a warning, never a refusal.",
      conceptShape: conceptShapeFor(
        delivery.lens.wordLimit,
        sceneLimitFor(composed),
        trick !== null,
      ),
    },
  };
}
