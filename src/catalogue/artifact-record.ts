import {
  ArtifactKey,
  JobKey,
  artifactKindOf,
  artifactKinds,
} from "../artifact/rules.ts";
import type { ArtifactKind, Stage } from "../artifact/rules.ts";
import { parseRequestContent } from "../concept/rules.ts";
import type { RequestContent } from "../concept/rules.ts";
import {
  fieldOf,
  layerNameOf,
  settingNameOf,
  unknownFieldOf,
} from "../settings/rules.ts";
import type {
  KindSettings,
  PackReference,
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

type MemeImageProvenance = {
  readonly conceptSha256: string;
  readonly requestSha256: string;
  readonly sent: RequestContent;
  readonly studio: string;
  readonly askedBy: string;
  readonly costUsCents: number;
  readonly settings: ResolvedSettings;
};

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
  readonly pictureSha256: string;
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

function parseReference(raw: unknown): PackReference | undefined {
  if (typeof raw !== "string") return undefined;
  const match = /^([a-z][a-z0-9-]*)@([1-9][0-9]*)$/.exec(raw);
  const name = match?.[1];
  const version = Number(match?.[2]);
  return name && Number.isSafeInteger(version)
    ? `${name}@${version}`
    : undefined;
}

function parseSettings(
  raw: unknown,
  kind: KindSettings,
): ResolvedSettings | undefined {
  const archetype = textOf(raw, "archetype");
  const profile = fieldOf(raw, "profile");
  const rawValues = fieldOf(raw, "values");
  const rawReferences = fieldOf(raw, "packReferences");
  if (
    archetype === undefined ||
    (profile !== null && typeof profile !== "string") ||
    !Array.isArray(rawValues) ||
    !Array.isArray(rawReferences)
  )
    return undefined;
  const values = rawValues.map((value) => parseSetting(value, kind));
  const packReferences = rawReferences.map(parseReference);
  if (values.includes(undefined) || packReferences.includes(undefined))
    return undefined;
  return {
    archetype,
    profile,
    values: values.filter((item) => item !== undefined),
    packReferences: packReferences.filter((item) => item !== undefined),
  };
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

const provenanceFields = [
  "conceptSha256",
  "requestSha256",
  "sent",
  "studio",
  "askedBy",
  "costUsCents",
  "settings",
];

function parseMemeImageProvenance(
  raw: unknown,
): MemeImageProvenance | undefined {
  const conceptSha256 = textOf(raw, "conceptSha256");
  const requestSha256 = textOf(raw, "requestSha256");
  const sent = parseRequestContent(fieldOf(raw, "sent"));
  const studio = textOf(raw, "studio");
  const askedBy = textOf(raw, "askedBy");
  const costUsCents = fieldOf(raw, "costUsCents");
  const settings = parseSettings(
    fieldOf(raw, "settings"),
    artifactKinds["meme-image"].settings,
  );
  if (
    !conceptSha256 ||
    !requestSha256 ||
    !sent ||
    !studio ||
    !askedBy ||
    typeof costUsCents !== "number" ||
    !Number.isFinite(costUsCents) ||
    !settings ||
    unknownFieldOf(raw, provenanceFields) !== undefined
  )
    return undefined;
  return {
    conceptSha256,
    requestSha256,
    sent,
    studio,
    askedBy,
    costUsCents,
    settings,
  };
}

const memeImageFields = [
  "key",
  "kind",
  "stage",
  "pictureSha256",
  "provenance",
  "kept",
];

function parseMemeImage(raw: unknown): MemeImageParts | undefined {
  const pictureSha256 = textOf(raw, "pictureSha256");
  const provenance = parseMemeImageProvenance(fieldOf(raw, "provenance"));
  return pictureSha256 &&
    provenance &&
    unknownFieldOf(raw, memeImageFields) === undefined
    ? { kind: "meme-image", pictureSha256, provenance }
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
        pictureSha256: record.pictureSha256,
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
      return record.pictureSha256;
    default: {
      const unhandled: never = record;
      return unhandled;
    }
  }
}
