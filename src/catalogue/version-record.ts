import {
  fieldOf,
  parsePackReference,
  sha256TextOf,
  unknownFieldOf,
} from "../pack/rules.ts";
import type { ArchetypeRecord, PackRecord } from "../settings/rules.ts";
import { textOf } from "./store.ts";

const archetypeRecordFields = ["name", "version", "privateSha256"];
const packRecordFields = ["reference", "sha256", "private"];

export function parseArchetypeRecord(
  raw: unknown,
): ArchetypeRecord | undefined {
  const name = textOf(raw, "name");
  const version = fieldOf(raw, "version");
  const rawSha256 = fieldOf(raw, "privateSha256");
  const privateSha256 = sha256TextOf(rawSha256);
  if (
    !name ||
    (rawSha256 !== undefined &&
      (privateSha256 === undefined ||
        parsePackReference(`${name}@${String(version)}`) === undefined)) ||
    (version !== null &&
      (typeof version !== "number" ||
        !Number.isSafeInteger(version) ||
        version < 1)) ||
    unknownFieldOf(raw, archetypeRecordFields) !== undefined
  )
    return undefined;
  return {
    name,
    version,
    ...(privateSha256 === undefined ? {} : { privateSha256 }),
  };
}

export function parsePackRecord(raw: unknown): PackRecord | undefined {
  const reference = parsePackReference(fieldOf(raw, "reference"));
  const rawSha256 = fieldOf(raw, "sha256");
  const sha256 = rawSha256 === null ? null : sha256TextOf(rawSha256);
  const isPrivate = fieldOf(raw, "private");
  if (
    reference === undefined ||
    sha256 === undefined ||
    (isPrivate !== undefined && (isPrivate !== true || sha256 === null)) ||
    unknownFieldOf(raw, packRecordFields) !== undefined
  )
    return undefined;
  return {
    reference,
    sha256,
    ...(isPrivate === true ? { private: true } : {}),
  };
}
