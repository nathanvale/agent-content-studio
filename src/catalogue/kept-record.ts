import { fieldOf, sha256TextOf, unknownFieldOf } from "../pack/rules.ts";
import { textOf } from "./store.ts";

export type KeptRecord = {
  readonly name: string;
  readonly contentHash: string;
  readonly place?: string;
};

export type KeepPlace = {
  readonly contentHash: string;
  readonly folder: string;
};

const keptFields = ["name", "contentHash", "place"];
const keepPlaceFields = ["contentHash", "folder"];

function hasControlChar(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function validPlaceText(raw: unknown): string | undefined {
  return typeof raw === "string" &&
    raw.length > 0 &&
    raw.length <= 256 &&
    raw === raw.trim() &&
    !hasControlChar(raw)
    ? raw
    : undefined;
}

export function parseKept(raw: unknown): KeptRecord | null | undefined {
  if (raw === null) return null;
  if (unknownFieldOf(raw, keptFields) !== undefined) return undefined;
  const name = textOf(raw, "name");
  const contentHash = textOf(raw, "contentHash");
  if (!name || !contentHash) return undefined;
  const rawPlace = fieldOf(raw, "place");
  if (rawPlace === undefined) return { name, contentHash };
  const place = validPlaceText(rawPlace);
  return place !== undefined ? { name, contentHash, place } : undefined;
}

export function parseKeepPlace(raw: unknown): KeepPlace | undefined {
  if (unknownFieldOf(raw, keepPlaceFields) !== undefined) return undefined;
  const contentHash = sha256TextOf(fieldOf(raw, "contentHash"));
  const folder = validPlaceText(fieldOf(raw, "folder"));
  return contentHash !== undefined && folder !== undefined
    ? { contentHash, folder }
    : undefined;
}

export function keepPlaceJson(record: KeepPlace): unknown {
  return { contentHash: record.contentHash, folder: record.folder };
}
