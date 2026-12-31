import {
  infographicSettingsFrom,
  keyMessageFrom,
  parseSavedOutline,
} from "../infographic/rules.ts";
import type { InfographicSettings, Outline } from "../infographic/rules.ts";
import { studioMarkFrom } from "../keep/rules.ts";
import type { StudioMark } from "../keep/rules.ts";
import { fieldOf, sha256TextOf, unknownFieldOf } from "../pack/rules.ts";
import { textOf } from "./store.ts";

type InfographicCost = {
  readonly usCents: number;
  readonly costFrom: "usage" | "estimate";
};

type InfographicProvenance = {
  readonly studio: string;
  readonly madeBy: StudioMark;
  readonly madeAt: string;
  readonly requestSha256: string;
  readonly askedBy: string;
  readonly keyMessage: string;
  readonly sourceName: string;
  readonly sourceSha256: string;
  readonly settings: InfographicSettings & { readonly focus: string | null };
  readonly outline: Outline | null;
  readonly cost: InfographicCost | null;
};

export type InfographicParts = {
  readonly kind: "infographic";
  readonly imageSha256: string;
  readonly provenance: InfographicProvenance;
};

const recordFields = [
  "key",
  "kind",
  "stage",
  "imageSha256",
  "provenance",
  "kept",
];
const provenanceFields = [
  "studio",
  "madeBy",
  "madeAt",
  "requestSha256",
  "askedBy",
  "keyMessage",
  "sourceName",
  "sourceSha256",
  "settings",
  "outline",
  "cost",
];

export function parseCost(raw: unknown): InfographicCost | null | undefined {
  if (raw === null) return null;
  const usCents = fieldOf(raw, "usCents");
  const costFrom = fieldOf(raw, "costFrom");
  return typeof usCents === "number" &&
    Number.isFinite(usCents) &&
    usCents >= 0 &&
    (costFrom === "usage" || costFrom === "estimate") &&
    unknownFieldOf(raw, ["usCents", "costFrom"]) === undefined
    ? { usCents, costFrom }
    : undefined;
}

function timeFrom(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const time = Date.parse(raw);
  return !Number.isNaN(time) && new Date(time).toISOString() === raw
    ? raw
    : undefined;
}

function parseProvenance(raw: unknown): InfographicProvenance | undefined {
  const studio = textOf(raw, "studio");
  const madeBy = studioMarkFrom(fieldOf(raw, "madeBy"));
  const madeAt = timeFrom(fieldOf(raw, "madeAt"));
  const requestSha256 = sha256TextOf(fieldOf(raw, "requestSha256"));
  const askedBy = textOf(raw, "askedBy");
  const keyMessage = keyMessageFrom(fieldOf(raw, "keyMessage"));
  const sourceName = textOf(raw, "sourceName");
  const sourceSha256 = sha256TextOf(fieldOf(raw, "sourceSha256"));
  const settings = infographicSettingsFrom(fieldOf(raw, "settings"));
  const rawOutline = fieldOf(raw, "outline");
  const outline = rawOutline === null ? null : parseSavedOutline(rawOutline);
  const cost = parseCost(fieldOf(raw, "cost"));
  if (
    !studio ||
    madeBy === undefined ||
    madeAt === undefined ||
    !askedBy ||
    !sourceName ||
    requestSha256 === undefined ||
    keyMessage === undefined ||
    sourceSha256 === undefined ||
    settings === undefined ||
    outline === undefined ||
    cost === undefined ||
    unknownFieldOf(raw, provenanceFields) !== undefined
  )
    return undefined;
  return {
    studio,
    madeBy,
    madeAt,
    requestSha256,
    askedBy,
    keyMessage,
    sourceName,
    sourceSha256,
    settings,
    outline,
    cost,
  };
}

export function parseInfographic(raw: unknown): InfographicParts | undefined {
  const imageSha256 = sha256TextOf(fieldOf(raw, "imageSha256"));
  const provenance = parseProvenance(fieldOf(raw, "provenance"));
  return imageSha256 !== undefined &&
    provenance !== undefined &&
    unknownFieldOf(raw, recordFields) === undefined
    ? { kind: "infographic", imageSha256, provenance }
    : undefined;
}
