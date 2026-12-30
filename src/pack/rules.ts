import { createHash } from "node:crypto";
import {
  fieldOf,
  parseLens,
  plainTextOf,
  unknownFieldOf,
} from "../lens/rules.ts";
import type { Lens } from "../lens/rules.ts";
import { parsePackOffLimits } from "../off-limits/rules.ts";

export { fieldOf, plainTextOf, unknownFieldOf };

export type Refused = {
  readonly ok: false;
  readonly cause: string;
  readonly repair: string;
};

export type Parsed<T> = { readonly ok: true; readonly value: T } | Refused;

export type PackReference = `${string}@${number}`;

export type MemeItemList = "characters" | "props" | "places";

export const memeItemLists: readonly MemeItemList[] = [
  "characters",
  "props",
  "places",
];

type MemePackImage = {
  readonly file: string;
  readonly sha256: string;
};

export type MemePackStyle = {
  readonly rules: string;
  readonly image: MemePackImage;
};

export type MemePackItem = {
  readonly looksLike: string;
  readonly meaning: string;
  readonly image: MemePackImage | null;
};

export type MemePack = {
  readonly kind: "meme";
  readonly reference: PackReference;
  readonly version: number;
  readonly sha256: string;
  readonly style: MemePackStyle | null;
  readonly lens: Lens | null;
  readonly offLimits: readonly string[];
  readonly characters: Readonly<Record<string, MemePackItem>>;
  readonly props: Readonly<Record<string, MemePackItem>>;
  readonly places: Readonly<Record<string, MemePackItem>>;
};

const knownPackFormat = 1;
const packSchema = `urn:agent-content-studio:pack-format:${String(knownPackFormat)}`;
const packNamePattern = /^[a-z][a-z0-9-]{0,63}$/;
export const memeSettingsFields: readonly string[] = [
  "style",
  "lens",
  "off-limits",
  "characters",
  "props",
  "places",
];
const styleFields = ["rules", "image"];
const itemFields = ["looksLike", "meaning", "image"];
const imageFields = ["file", "sha256"];
const pngFilePattern = /^[a-z0-9][a-z0-9-]*\.png$/;
const sha256Pattern = /^[0-9a-f]{64}$/;
export const styleRulesLimit = 500;
export const itemTextLimit = 200;

export function sha256TextOf(value: unknown): string | undefined {
  return typeof value === "string" && sha256Pattern.test(value)
    ? value
    : undefined;
}

export const packFields: readonly string[] = [
  "$schema",
  "packFormat",
  "name",
  "version",
  "settings",
];

function refuse(cause: string, repair: string): Refused {
  return { ok: false, cause, repair };
}

export function packNameOf(value: unknown): string | undefined {
  return typeof value === "string" && packNamePattern.test(value)
    ? value
    : undefined;
}

export function parsePackIdentity(
  raw: unknown,
  noun: "Pack" | "Archetype",
): Parsed<{ readonly name: string; readonly version: number }> {
  const name = packNameOf(fieldOf(raw, "name"));
  const version = fieldOf(raw, "version");
  if (
    name === undefined ||
    typeof version !== "number" ||
    !Number.isSafeInteger(version) ||
    version < 1
  )
    return refuse(
      `The ${noun} has no valid name and version`,
      `Give the ${noun} a lower-case "name" and a whole-number "version" of 1 or more.`,
    );
  return { ok: true, value: { name, version } };
}

export function parsePackReference(raw: unknown): PackReference | undefined {
  if (typeof raw !== "string") return undefined;
  const match = /^([a-z][a-z0-9-]{0,63})@([1-9][0-9]*)$/.exec(raw);
  const name = match?.[1];
  const version = Number(match?.[2]);
  return name && Number.isSafeInteger(version)
    ? `${name}@${version}`
    : undefined;
}

export function packSha256Of(raw: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(raw) ?? "undefined")
    .digest("hex");
}

function rawPackReferenceOf(raw: unknown): PackReference | undefined {
  const name = packNameOf(fieldOf(raw, "name"));
  const version = fieldOf(raw, "version");
  return name !== undefined &&
    typeof version === "number" &&
    Number.isSafeInteger(version) &&
    version >= 1
    ? `${name}@${version}`
    : undefined;
}

export class RefusedPack {
  readonly reference: string;
  readonly refused: Refused;
  constructor(reference: string, refused: Refused) {
    this.reference = reference;
    this.refused = refused;
  }
}

export function findRawPack(
  reference: PackReference,
  rawPacks: readonly unknown[],
  archetype: string,
): Parsed<unknown> {
  for (const raw of rawPacks)
    if (raw instanceof RefusedPack && raw.reference === reference)
      return raw.refused;
  const matches = rawPacks.filter(
    (raw) => rawPackReferenceOf(raw) === reference,
  );
  if (matches.length === 0)
    return refuse(
      `The ${archetype} Archetype names Pack ${reference}, which no loaded Pack provides`,
      `Restore Pack ${reference} in this release's packs folder.`,
    );
  if (matches.length > 1)
    return refuse(
      `Two loaded Packs have the Pack reference ${reference}`,
      "Keep one of them, or give the changed Pack a new version.",
    );
  return { ok: true, value: matches[0] };
}

export function parsePackFormat(
  raw: unknown,
): Parsed<{ readonly reference: PackReference; readonly version: number }> {
  const format = fieldOf(raw, "packFormat");
  if (format !== knownPackFormat)
    return refuse(
      `The Pack declares packFormat ${JSON.stringify(format ?? null)}, and this release reads only packFormat ${String(knownPackFormat)}`,
      `Upgrade agent-content-studio to a release that reads that packFormat, or rewrite the Pack as packFormat ${String(knownPackFormat)}.`,
    );
  const schema = fieldOf(raw, "$schema");
  if (schema !== packSchema)
    return refuse(
      `The Pack declares $schema ${JSON.stringify(schema ?? null)}, not ${packSchema}`,
      `Set "$schema" to "${packSchema}" in the Pack file.`,
    );
  const identity = parsePackIdentity(raw, "Pack");
  if (!identity.ok) return identity;
  return {
    ok: true,
    value: {
      reference: `${identity.value.name}@${identity.value.version}`,
      version: identity.value.version,
    },
  };
}

function parseImageRef(
  raw: unknown,
  pack: PackReference,
  where: string,
): Parsed<MemePackImage> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return refuse(
      `Pack ${pack} ${where} image is not an object`,
      `Give ${where} in Pack ${pack} an image object with "file" and "sha256".`,
    );
  const unknown = unknownFieldOf(raw, imageFields);
  if (unknown !== undefined)
    return refuse(
      `Pack ${pack} ${where} image has unknown field ${JSON.stringify(unknown)}`,
      `Keep only "file" and "sha256" in ${where} image in Pack ${pack}.`,
    );
  const file = fieldOf(raw, "file");
  const sha256 = sha256TextOf(fieldOf(raw, "sha256"));
  if (typeof file !== "string" || !pngFilePattern.test(file))
    return refuse(
      `Pack ${pack} ${where} image file ${JSON.stringify(file ?? null)} is not a plain lower-case .png name`,
      `Use a plain lower-case .png file name with no folder part for ${where} in Pack ${pack}.`,
    );
  if (sha256 === undefined)
    return refuse(
      `Pack ${pack} ${where} image has no valid SHA-256`,
      `Set "sha256" to the 64-character lower-case SHA-256 of ${file} in Pack ${pack}.`,
    );
  return { ok: true, value: { file, sha256 } };
}

function parseStyle(raw: unknown, pack: PackReference): Parsed<MemePackStyle> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return refuse(
      `Pack ${pack} style is not an object`,
      `Give Pack ${pack} a style object with "rules" and "image".`,
    );
  const unknown = unknownFieldOf(raw, styleFields);
  if (unknown !== undefined)
    return refuse(
      `Pack ${pack} style has unknown field ${JSON.stringify(unknown)}`,
      `Keep only "rules" and "image" in style of Pack ${pack}.`,
    );
  const rules = plainTextOf(fieldOf(raw, "rules"), styleRulesLimit);
  if (rules === undefined)
    return refuse(
      `Pack ${pack} style rules must be 1 to ${String(styleRulesLimit)} characters on one line with no control characters`,
      `Rewrite style.rules in Pack ${pack} as one line of 1 to ${String(styleRulesLimit)} characters.`,
    );
  const image = parseImageRef(fieldOf(raw, "image"), pack, "style");
  if (!image.ok) return image;
  return { ok: true, value: { rules, image: image.value } };
}

function parseMemeItem(
  raw: unknown,
  pack: PackReference,
  list: MemeItemList,
  key: string,
): Parsed<MemePackItem> {
  const where = `${list} item ${key}`;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return refuse(
      `Pack ${pack} ${where} is not an object`,
      `Give ${where} in Pack ${pack} an object with "looksLike", "meaning" and optional "image".`,
    );
  const unknown = unknownFieldOf(raw, itemFields);
  if (unknown !== undefined)
    return refuse(
      `Pack ${pack} ${where} has unknown field ${JSON.stringify(unknown)}`,
      `Keep only "looksLike", "meaning" and optional "image" on ${where} in Pack ${pack}.`,
    );
  const looksLike = plainTextOf(fieldOf(raw, "looksLike"), itemTextLimit);
  if (looksLike === undefined)
    return refuse(
      `Pack ${pack} ${where} looksLike must be 1 to ${String(itemTextLimit)} characters on one line with no control characters`,
      `Rewrite looksLike for ${where} in Pack ${pack}.`,
    );
  const meaning = plainTextOf(fieldOf(raw, "meaning"), itemTextLimit);
  if (meaning === undefined)
    return refuse(
      `Pack ${pack} ${where} meaning must be 1 to ${String(itemTextLimit)} characters on one line with no control characters`,
      `Rewrite meaning for ${where} in Pack ${pack}.`,
    );
  const rawImage = fieldOf(raw, "image");
  if (rawImage === undefined)
    return { ok: true, value: { looksLike, meaning, image: null } };
  const image = parseImageRef(rawImage, pack, where);
  if (!image.ok) return image;
  return { ok: true, value: { looksLike, meaning, image: image.value } };
}

function parseItemMap(
  raw: unknown,
  pack: PackReference,
  list: MemeItemList,
): Parsed<Readonly<Record<string, MemePackItem>>> {
  if (raw === undefined) return { ok: true, value: {} };
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return refuse(
      `Pack ${pack} ${list} is not an object`,
      `Write ${list} in Pack ${pack} as an object keyed by Merge key.`,
    );
  const items: Record<string, MemePackItem> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (packNameOf(key) === undefined)
      return refuse(
        `Pack ${pack} ${list} has invalid Merge key ${JSON.stringify(key)}`,
        `Use a lower-case Merge key of letters, digits and dashes in Pack ${pack}.`,
      );
    const parsed = parseMemeItem(value, pack, list, key);
    if (!parsed.ok) return parsed;
    items[key] = parsed.value;
  }
  return { ok: true, value: items };
}

function parseOptionalSetting<T>(
  raw: unknown,
  fallback: T,
  parse: (value: unknown) => Parsed<T>,
): Parsed<T> {
  return raw === undefined ? { ok: true, value: fallback } : parse(raw);
}

function parseMemeSettings(
  rawSettings: unknown,
  reference: PackReference,
): Parsed<
  Pick<
    MemePack,
    "style" | "lens" | "offLimits" | "characters" | "props" | "places"
  >
> {
  const unknownSetting = unknownFieldOf(rawSettings, memeSettingsFields);
  if (unknownSetting !== undefined)
    return refuse(
      `Pack ${reference} sets ${unknownSetting}, which a meme Pack does not declare`,
      `Remove ${unknownSetting} from Pack ${reference}; a meme Pack may set only ${memeSettingsFields.join(", ")}.`,
    );
  const style = parseOptionalSetting<MemePackStyle | null>(
    fieldOf(rawSettings, "style"),
    null,
    (value) => parseStyle(value, reference),
  );
  if (!style.ok) return style;
  const lens = parseOptionalSetting<Lens | null>(
    fieldOf(rawSettings, "lens"),
    null,
    (value) => parseLens(value, reference),
  );
  if (!lens.ok) return lens;
  const offLimits = parseOptionalSetting<readonly string[]>(
    fieldOf(rawSettings, "off-limits"),
    [],
    (value) => parsePackOffLimits(value, reference),
  );
  if (!offLimits.ok) return offLimits;
  const characters = parseItemMap(
    fieldOf(rawSettings, "characters"),
    reference,
    "characters",
  );
  if (!characters.ok) return characters;
  const props = parseItemMap(fieldOf(rawSettings, "props"), reference, "props");
  if (!props.ok) return props;
  const places = parseItemMap(
    fieldOf(rawSettings, "places"),
    reference,
    "places",
  );
  if (!places.ok) return places;
  return {
    ok: true,
    value: {
      style: style.value,
      lens: lens.value,
      offLimits: offLimits.value,
      characters: characters.value,
      props: props.value,
      places: places.value,
    },
  };
}

export function parseMemePack(raw: unknown): Parsed<MemePack> {
  const header = parsePackFormat(raw);
  if (!header.ok) return header;
  const { reference, version } = header.value;
  const unknownTop = unknownFieldOf(raw, packFields);
  if (unknownTop !== undefined)
    return refuse(
      `Pack ${reference} has the field ${JSON.stringify(unknownTop)}, which packFormat ${String(knownPackFormat)} does not have`,
      `Remove ${JSON.stringify(unknownTop)} from Pack ${reference}; a Pack holds only ${packFields.join(", ")}.`,
    );
  const rawSettings = fieldOf(raw, "settings");
  if (
    typeof rawSettings !== "object" ||
    rawSettings === null ||
    Array.isArray(rawSettings)
  )
    return refuse(
      `Pack ${reference} has no settings object`,
      `Give Pack ${reference} a "settings" object.`,
    );
  const settings = parseMemeSettings(rawSettings, reference);
  if (!settings.ok) return settings;
  return {
    ok: true,
    value: {
      kind: "meme",
      reference,
      version,
      sha256: packSha256Of(raw),
      ...settings.value,
    },
  };
}
