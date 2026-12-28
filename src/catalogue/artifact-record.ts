import {
  ArtifactKey,
  JobKey,
  artifactKindOf,
  artifactKinds,
} from "../artifact/rules.ts";
import type { ArtifactKind, Stage } from "../artifact/rules.ts";
import { parseStoredMemeAnswer } from "../concept/answer/rules.ts";
import type { StoredMemeAnswer } from "../concept/answer/rules.ts";
import {
  imageSourceTypeOf,
  parseMadeFrom,
  parseMemeItems,
  parseRequestContent,
  parseResolvedStyle,
  parseStoredReferences,
} from "../concept/rules.ts";
import type {
  ImageSourceType,
  MemeItem,
  RequestContent,
  ResolvedStyle,
  StoredReference,
} from "../concept/rules.ts";
import {
  fieldOf,
  parsePackReference,
  sha256TextOf,
  unknownFieldOf,
} from "../pack/rules.ts";
import { layerNameOf, settingNameOf } from "../settings/rules.ts";
import type {
  ArchetypeRecord,
  KindSettings,
  PackRecord,
  ResolvedSetting,
  ResolvedSettings,
} from "../settings/rules.ts";
import { textOf } from "./store.ts";

type SourceProvenance = {
  readonly sourceName: string;
  readonly sourceSha256: string;
  readonly studio: string;
  readonly settings: ResolvedSettings;
};

type DrawnMemeProvenance = {
  readonly kind: "drawn";
  readonly conceptSha256: string;
  readonly requestSha256: string;
  readonly sent: RequestContent;
  readonly studio: string;
  readonly askedBy: string;
  readonly costUsCents: number;
  readonly costFrom?: "estimate";
  readonly settings: ResolvedSettings;
  readonly style: ResolvedStyle | null;
  readonly items: readonly MemeItem[];
  readonly references: readonly StoredReference[];
  readonly answers?: StoredMemeAnswer;
};

type HandedInMemeProvenance = {
  readonly kind: "handed-in";
  readonly conceptSha256: string;
  readonly finishedPrompt: string | null;
  readonly madeWith: string;
  readonly digitalSourceType: ImageSourceType;
  readonly askedBy: string;
  readonly settings: ResolvedSettings;
  readonly style: ResolvedStyle | null;
  readonly items: readonly MemeItem[];
  readonly references: readonly StoredReference[];
  readonly answers?: StoredMemeAnswer;
};

type MemeImageProvenance = DrawnMemeProvenance | HandedInMemeProvenance;

type KeptRecord = {
  readonly name: string;
  readonly contentHash: string;
};

type AudioOverviewParts = {
  readonly kind: "audio-overview";
  readonly jobKey: JobKey;
  readonly audioSha256: string;
  readonly provenance: SourceProvenance;
};

type MemeImageParts = {
  readonly kind: "meme-image";
  readonly imageSha256: string;
  readonly provenance: MemeImageProvenance;
};

export type ArtifactContent = AudioOverviewParts | MemeImageParts;

type OfKind<Parts> = {
  readonly key: ArtifactKey;
  readonly stage: Stage;
  readonly kept: KeptRecord | null;
} & Parts;

export type AudioOverviewRecord = OfKind<AudioOverviewParts>;
export type MemeImageRecord = OfKind<MemeImageParts>;
export type ArtifactRecord = AudioOverviewRecord | MemeImageRecord;

function parseSetting(
  raw: unknown,
  kind: KindSettings,
): ResolvedSetting | undefined {
  const name = settingNameOf(textOf(raw, "name") ?? "", kind);
  const layer = layerNameOf(textOf(raw, "layer") ?? "");
  const value = textOf(raw, "value");
  const from = textOf(raw, "from");
  if (!name || !layer || value === undefined || from === undefined)
    return undefined;
  return { name, value, layer, from };
}

const archetypeStampFields = ["name", "version"];
const packStampFields = ["reference", "sha256"];
const newSettingsFields = ["archetypes", "packs", "profile", "values"];
const oldSettingsFields = ["archetype", "packReferences", "profile", "values"];

function parseArchetypeStamp(raw: unknown): ArchetypeRecord | undefined {
  const name = textOf(raw, "name");
  const version = fieldOf(raw, "version");
  if (
    !name ||
    (version !== null &&
      (typeof version !== "number" ||
        !Number.isSafeInteger(version) ||
        version < 1)) ||
    unknownFieldOf(raw, archetypeStampFields) !== undefined
  )
    return undefined;
  return { name, version };
}

function parsePackStamp(raw: unknown): PackRecord | undefined {
  const reference = parsePackReference(fieldOf(raw, "reference"));
  const rawSha256 = fieldOf(raw, "sha256");
  const sha256 = rawSha256 === null ? null : sha256TextOf(rawSha256);
  if (
    reference === undefined ||
    sha256 === undefined ||
    unknownFieldOf(raw, packStampFields) !== undefined
  )
    return undefined;
  return { reference, sha256 };
}

function parseNewSettings(
  raw: unknown,
  rawArchetypes: unknown,
  profile: string | null,
  values: readonly ResolvedSetting[],
  strictFields: boolean,
): ResolvedSettings | undefined {
  const rawPacks = fieldOf(raw, "packs");
  if (
    !Array.isArray(rawArchetypes) ||
    !Array.isArray(rawPacks) ||
    (strictFields && unknownFieldOf(raw, newSettingsFields) !== undefined)
  )
    return undefined;
  const archetypes = rawArchetypes.map(parseArchetypeStamp);
  const packs = rawPacks.map(parsePackStamp);
  if (archetypes.includes(undefined) || packs.includes(undefined))
    return undefined;
  const [firstArchetype, ...restArchetypes] = archetypes.filter(
    (item) => item !== undefined,
  );
  if (firstArchetype === undefined) return undefined;
  return {
    archetypes: [firstArchetype, ...restArchetypes],
    packs: packs.filter((item) => item !== undefined),
    profile,
    values,
  };
}

function parseLegacySettings(
  raw: unknown,
  profile: string | null,
  values: readonly ResolvedSetting[],
  strictFields: boolean,
): ResolvedSettings | undefined {
  const archetype = textOf(raw, "archetype");
  const rawReferences = fieldOf(raw, "packReferences");
  if (
    archetype === undefined ||
    !Array.isArray(rawReferences) ||
    (strictFields && unknownFieldOf(raw, oldSettingsFields) !== undefined)
  )
    return undefined;
  const packReferences = rawReferences.map(parsePackReference);
  if (packReferences.includes(undefined)) return undefined;
  return {
    archetypes: [{ name: archetype, version: null }],
    packs: packReferences
      .filter((item) => item !== undefined)
      .map((reference) => ({ reference, sha256: null })),
    profile,
    values,
  };
}

function parseSettings(
  raw: unknown,
  kind: KindSettings,
  strictFields = false,
): ResolvedSettings | undefined {
  const profile = fieldOf(raw, "profile");
  const rawValues = fieldOf(raw, "values");
  if (
    (profile !== null && typeof profile !== "string") ||
    !Array.isArray(rawValues)
  )
    return undefined;
  const values = rawValues.map((value) => parseSetting(value, kind));
  if (values.includes(undefined)) return undefined;
  const parsedValues = values.filter((item) => item !== undefined);
  const rawArchetypes = fieldOf(raw, "archetypes");
  return rawArchetypes !== undefined
    ? parseNewSettings(raw, rawArchetypes, profile, parsedValues, strictFields)
    : parseLegacySettings(raw, profile, parsedValues, strictFields);
}

function parseSourceProvenance(raw: unknown): SourceProvenance | undefined {
  const sourceName = textOf(raw, "sourceName");
  const sourceSha256 = textOf(raw, "sourceSha256");
  const studio = textOf(raw, "studio");
  const settings = parseSettings(
    fieldOf(raw, "settings"),
    artifactKinds["audio-overview"].settings,
  );
  if (!sourceName || !sourceSha256 || !studio || !settings) return undefined;
  return { sourceName, sourceSha256, studio, settings };
}

function parseKept(raw: unknown): KeptRecord | null | undefined {
  if (raw === null) return null;
  const name = textOf(raw, "name");
  const contentHash = textOf(raw, "contentHash");
  return name && contentHash ? { name, contentHash } : undefined;
}

function parseAudioOverview(raw: unknown): AudioOverviewParts | undefined {
  const jobKey = JobKey.parse(textOf(raw, "jobKey") ?? "");
  const audioSha256 = textOf(raw, "audioSha256");
  const provenance = parseSourceProvenance(fieldOf(raw, "provenance"));
  return jobKey.ok && audioSha256 && provenance
    ? {
        kind: "audio-overview",
        jobKey: jobKey.value,
        audioSha256,
        provenance,
      }
    : undefined;
}

const drawnProvenanceFields = [
  "kind",
  "conceptSha256",
  "requestSha256",
  "sent",
  "studio",
  "askedBy",
  "costUsCents",
  "costFrom",
  "settings",
  "style",
  "items",
  "references",
  "answers",
];

const handedInProvenanceFields = [
  "kind",
  "conceptSha256",
  "finishedPrompt",
  "madeWith",
  "digitalSourceType",
  "askedBy",
  "settings",
  "style",
  "items",
  "references",
  "answers",
];

function parseCompositionFields(raw: unknown):
  | {
      readonly style: ResolvedStyle | null;
      readonly items: readonly MemeItem[];
      readonly references: readonly StoredReference[];
      readonly answers?: StoredMemeAnswer;
    }
  | undefined {
  const rawStyle = fieldOf(raw, "style");
  const style = rawStyle === undefined ? null : parseResolvedStyle(rawStyle);
  const rawItems = fieldOf(raw, "items");
  const items = rawItems === undefined ? [] : parseMemeItems(rawItems);
  const rawReferences = fieldOf(raw, "references");
  const references =
    rawReferences === undefined ? [] : parseStoredReferences(rawReferences);
  const rawAnswers = fieldOf(raw, "answers");
  const answers =
    rawAnswers === undefined ? null : parseStoredMemeAnswer(rawAnswers);
  if (
    style === undefined ||
    items === undefined ||
    references === undefined ||
    answers === undefined
  )
    return undefined;
  return answers === null
    ? { style, items, references }
    : { style, items, references, answers };
}

function parseDrawnProvenance(
  raw: unknown,
  conceptSha256: string,
  askedBy: string,
  settings: ResolvedSettings,
): DrawnMemeProvenance | undefined {
  const requestSha256 = textOf(raw, "requestSha256");
  const sent = parseRequestContent(fieldOf(raw, "sent"));
  const studio = textOf(raw, "studio");
  const costUsCents = fieldOf(raw, "costUsCents");
  const costFrom = fieldOf(raw, "costFrom");
  const composition = parseCompositionFields(raw);
  if (
    !requestSha256 ||
    !sent ||
    !studio ||
    typeof costUsCents !== "number" ||
    !Number.isFinite(costUsCents) ||
    (costFrom !== undefined && costFrom !== "estimate") ||
    composition === undefined ||
    unknownFieldOf(raw, drawnProvenanceFields) !== undefined
  )
    return undefined;
  return {
    kind: "drawn",
    conceptSha256,
    requestSha256,
    sent,
    studio,
    askedBy,
    costUsCents,
    ...(costFrom === "estimate" ? { costFrom } : {}),
    settings,
    ...composition,
  };
}

function parseHandedInProvenance(
  raw: unknown,
  conceptSha256: string,
  askedBy: string,
  settings: ResolvedSettings,
): HandedInMemeProvenance | undefined {
  const madeWith = parseMadeFrom(fieldOf(raw, "madeWith"));
  const digitalSourceType = imageSourceTypeOf(
    fieldOf(raw, "digitalSourceType"),
  );
  const rawFinishedPrompt = fieldOf(raw, "finishedPrompt");
  const finishedPrompt =
    rawFinishedPrompt === undefined || rawFinishedPrompt === null
      ? null
      : typeof rawFinishedPrompt === "string" && rawFinishedPrompt.trim() !== ""
        ? rawFinishedPrompt
        : undefined;
  const composition = parseCompositionFields(raw);
  if (
    !madeWith.ok ||
    digitalSourceType === undefined ||
    finishedPrompt === undefined ||
    composition === undefined ||
    unknownFieldOf(raw, handedInProvenanceFields) !== undefined
  )
    return undefined;
  return {
    kind: "handed-in",
    conceptSha256,
    finishedPrompt,
    madeWith: madeWith.value,
    digitalSourceType,
    askedBy,
    settings,
    ...composition,
  };
}

function parseMemeImageProvenance(
  raw: unknown,
): MemeImageProvenance | undefined {
  const kind = textOf(raw, "kind");
  const conceptSha256 = textOf(raw, "conceptSha256");
  const askedBy = textOf(raw, "askedBy");
  const settings = parseSettings(
    fieldOf(raw, "settings"),
    artifactKinds["meme-image"].settings,
    true,
  );
  if (!conceptSha256 || !askedBy || !settings) return undefined;
  if (kind === "drawn")
    return parseDrawnProvenance(raw, conceptSha256, askedBy, settings);
  if (kind === "handed-in")
    return parseHandedInProvenance(raw, conceptSha256, askedBy, settings);
  return undefined;
}

const memeImageFields = [
  "key",
  "kind",
  "stage",
  "imageSha256",
  "provenance",
  "kept",
];

function parseMemeImage(raw: unknown): MemeImageParts | undefined {
  const imageSha256 = textOf(raw, "imageSha256");
  const provenance = parseMemeImageProvenance(fieldOf(raw, "provenance"));
  return imageSha256 &&
    provenance &&
    unknownFieldOf(raw, memeImageFields) === undefined
    ? { kind: "meme-image", imageSha256, provenance }
    : undefined;
}

const parsers = {
  "audio-overview": parseAudioOverview,
  "meme-image": parseMemeImage,
} satisfies Record<ArtifactKind, (raw: unknown) => ArtifactContent | undefined>;

export function parseArtifact(raw: unknown): ArtifactRecord | undefined {
  const rawKind = fieldOf(raw, "kind");
  const kind =
    rawKind === undefined ? "audio-overview" : artifactKindOf(rawKind);
  if (kind === undefined) return undefined;
  const key = ArtifactKey.parse(textOf(raw, "key") ?? "");
  const stage = textOf(raw, "stage");
  const parts = parsers[kind](raw);
  const kept = parseKept(fieldOf(raw, "kept"));
  if (
    !key.ok ||
    (stage !== "preview" && stage !== "final") ||
    !parts ||
    kept === undefined
  )
    return undefined;
  return { key: key.value, stage, kept, ...parts };
}

export function artifactJson(record: ArtifactRecord): unknown {
  const { key, kind, stage, provenance, kept } = record;
  const shared = { key: key.text, kind, stage };
  switch (record.kind) {
    case "audio-overview":
      return {
        ...shared,
        jobKey: record.jobKey.text,
        audioSha256: record.audioSha256,
        provenance,
        kept,
      };
    case "meme-image":
      return {
        ...shared,
        imageSha256: record.imageSha256,
        provenance,
        kept,
      };
    default: {
      const unhandled: never = record;
      return unhandled;
    }
  }
}

export function contentSha256Of(record: ArtifactRecord): string {
  switch (record.kind) {
    case "audio-overview":
      return record.audioSha256;
    case "meme-image":
      return record.imageSha256;
    default: {
      const unhandled: never = record;
      return unhandled;
    }
  }
}
