import type { Question } from "../doctor/rules.ts";

export type Refused = {
  readonly ok: false;
  readonly cause: string;
  readonly repair: string;
};
export type Parsed<T> = { readonly ok: true; readonly value: T } | Refused;

export type SettingRead =
  | { readonly ok: true; readonly value: string }
  | (Refused & { readonly applicability: "setup" | "person" });

type SettingName = "language" | "format" | "length" | "focus";
export type PackReference = `${string}@${number}`;
type LayerName = "declared-default" | "user" | "pack" | "run";

type SettingDeclaration =
  | {
      readonly kind: "choice";
      readonly choices: readonly [string, ...string[]];
      readonly fallback: string;
    }
  | {
      readonly kind: "text";
      readonly maxLength: number;
      readonly fallback: string;
    };

export type Pack = {
  readonly reference: PackReference;
  readonly settings: Readonly<Partial<Record<SettingName, string>>>;
};

export type Profile = {
  readonly name: string;
  readonly draft: boolean;
  readonly settings: Readonly<Partial<Record<SettingName, string>>>;
};

export type ResolvedSetting = {
  readonly name: SettingName;
  readonly value: string;
  readonly layer: LayerName;
  readonly from: string;
};

export type ResolvedSettings = {
  readonly archetype: string;
  readonly packReferences: readonly PackReference[];
  readonly profile: string | null;
  readonly values: readonly ResolvedSetting[];
};

const knownPackFormat = 1;

const layerNames: readonly LayerName[] = [
  "declared-default",
  "user",
  "pack",
  "run",
];

export function layerNameOf(key: string): LayerName | undefined {
  return layerNames.find((name) => name === key);
}

const declarations: Readonly<Record<SettingName, SettingDeclaration>> = {
  language: { kind: "text", maxLength: 16, fallback: "en" },
  format: {
    kind: "choice",
    choices: ["deep-dive", "brief", "critique", "debate"],
    fallback: "deep-dive",
  },
  length: {
    kind: "choice",
    choices: ["short", "default", "long"],
    fallback: "default",
  },
  focus: { kind: "text", maxLength: 500, fallback: "" },
};

export type KindSettings = {
  readonly archetype: string;
  readonly packReferences: readonly PackReference[];
  readonly names: readonly SettingName[];
};

export const audioOverviewSettings: KindSettings = {
  archetype: "audio-overview",
  packReferences: ["audio-overview@1"],
  names: ["language", "format", "length", "focus"],
};

export const memeImageSettings: KindSettings = {
  archetype: "meme-image",
  packReferences: [],
  names: [],
};

export const draftProfile: Profile = {
  name: "draft",
  draft: true,
  settings: { length: "short" },
};

function refuse(cause: string, repair: string): Refused {
  return { ok: false, cause, repair };
}

export function fieldOf(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return undefined;
  return Object.hasOwn(value, key) ? Reflect.get(value, key) : undefined;
}

export function unknownFieldOf(
  value: unknown,
  known: readonly string[],
): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  return Object.keys(value).find((field) => !known.includes(field));
}

export function settingNameOf(
  key: string,
  kind: KindSettings,
): SettingName | undefined {
  return kind.names.find((name) => name === key);
}

function checkSettingValue(name: SettingName, value: unknown): string | null {
  const declaration = declarations[name];
  if (typeof value !== "string") return `Setting ${name} is not text`;
  switch (declaration.kind) {
    case "choice":
      return declaration.choices.includes(value)
        ? null
        : `Setting ${name} is ${JSON.stringify(value)}, not one of ${declaration.choices.join(", ")}`;
    case "text":
      return value.length <= declaration.maxLength
        ? null
        : `Setting ${name} is longer than ${String(declaration.maxLength)} characters`;
    default: {
      const unhandled: never = declaration;
      return unhandled;
    }
  }
}

function parsePackSettings(
  reference: PackReference,
  raw: unknown,
  kind: KindSettings,
): Parsed<Partial<Record<SettingName, string>>> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return refuse(
      `Pack ${reference} has no settings object`,
      `Give Pack ${reference} a "settings" object of Setting values.`,
    );
  const settings: Partial<Record<SettingName, string>> = {};
  for (const [key, value] of Object.entries(raw)) {
    const name = settingNameOf(key, kind);
    if (name === undefined)
      return refuse(
        `Pack ${reference} sets ${key}, which the ${kind.archetype} Archetype does not declare`,
        `Remove ${key} from Pack ${reference}; a Pack may set only ${kind.names.join(", ")}.`,
      );
    const problem = checkSettingValue(name, value);
    if (problem !== null)
      return refuse(
        `${problem} in Pack ${reference}`,
        `Correct ${name} in Pack ${reference}.`,
      );
    if (typeof value === "string") settings[name] = value;
  }
  return { ok: true, value: settings };
}

const packSchema = `urn:agent-content-studio:pack-format:${String(knownPackFormat)}`;

function parsePackHeader(raw: unknown): Parsed<PackReference> {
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
  const name = fieldOf(raw, "name");
  const version = fieldOf(raw, "version");
  if (
    typeof name !== "string" ||
    !/^[a-z][a-z0-9-]{0,63}$/.test(name) ||
    typeof version !== "number" ||
    !Number.isSafeInteger(version) ||
    version < 1
  )
    return refuse(
      "The Pack has no valid name and version",
      'Give the Pack a lower-case "name" and a whole-number "version" of 1 or more.',
    );
  return { ok: true, value: `${name}@${version}` };
}

const packFields: readonly string[] = [
  "$schema",
  "packFormat",
  "name",
  "version",
  "settings",
];

export function parsePack(raw: unknown, kind: KindSettings): Parsed<Pack> {
  const header = parsePackHeader(raw);
  if (!header.ok) return header;
  const unknownField = Object.keys(raw ?? {}).find(
    (key) => !packFields.includes(key),
  );
  if (unknownField !== undefined) {
    const field = JSON.stringify(unknownField);
    return refuse(
      `Pack ${header.value} has the field ${field}, which packFormat ${String(knownPackFormat)} does not have`,
      `Remove ${field} from Pack ${header.value}; a Pack holds only ${packFields.join(", ")}.`,
    );
  }
  const settings = parsePackSettings(
    header.value,
    fieldOf(raw, "settings"),
    kind,
  );
  if (!settings.ok) return settings;
  return {
    ok: true,
    value: { reference: header.value, settings: settings.value },
  };
}

function packFor(
  reference: PackReference,
  packs: readonly Pack[],
  kind: KindSettings,
): Parsed<Pack> {
  const pack = packs.find((item) => item.reference === reference);
  return pack === undefined
    ? refuse(
        `The ${kind.archetype} Archetype names Pack ${reference}, which no loaded Pack provides`,
        `Restore Pack ${reference} in this release's packs folder.`,
      )
    : { ok: true, value: pack };
}

function resolveOne(
  name: SettingName,
  packs: readonly Pack[],
  profile: Profile | null,
  kind: KindSettings,
): ResolvedSetting {
  const fromProfile = profile?.settings[name];
  if (profile !== null && fromProfile !== undefined)
    return {
      name,
      value: fromProfile,
      layer: "run",
      from: `profile ${profile.name}`,
    };
  const fromPack = packs.findLast((pack) => pack.settings[name] !== undefined);
  const packValue = fromPack?.settings[name];
  if (fromPack !== undefined && packValue !== undefined)
    return { name, value: packValue, layer: "pack", from: fromPack.reference };
  return {
    name,
    value: declarations[name].fallback,
    layer: "declared-default",
    from: `${kind.archetype} Setting declaration`,
  };
}

export function resolveSettings(
  kind: KindSettings,
  packs: readonly Pack[],
  profile: Profile | null,
): Parsed<ResolvedSettings> {
  const references = packs.map((pack) => pack.reference);
  const repeated = references.find(
    (reference, at) => references.indexOf(reference) !== at,
  );
  if (repeated !== undefined)
    return refuse(
      `Two loaded Packs have the Pack reference ${repeated}`,
      "Keep one of them, or give the changed Pack a new version.",
    );
  const composed: Pack[] = [];
  for (const reference of kind.packReferences) {
    const pack = packFor(reference, packs, kind);
    if (!pack.ok) return pack;
    composed.push(pack.value);
  }
  return {
    ok: true,
    value: {
      archetype: kind.archetype,
      packReferences: composed.map((pack) => pack.reference),
      profile: profile?.name ?? null,
      values: kind.names.map((name) =>
        resolveOne(name, composed, profile, kind),
      ),
    },
  };
}

const keepFolderSetting = "keep-folder";
const driveFolderPattern = /^[A-Za-z0-9_-]{10,128}$/;

export function resolveKeepSetting(
  userLayer: unknown,
  where: string,
): Parsed<{
  readonly name: typeof keepFolderSetting;
  readonly value: string;
  readonly layer: "user";
  readonly from: string;
}> {
  const example = `{ "${keepFolderSetting}": "<the ID of a Drive folder you own>" }`;
  const value = fieldOf(userLayer, keepFolderSetting);
  if (value === undefined)
    return refuse(
      `The ${keepFolderSetting} Setting is not set in the user Layer at ${where}`,
      `Write ${example} to ${where}, then run this command again.`,
    );
  if (typeof value !== "string" || !driveFolderPattern.test(value))
    return refuse(
      `The ${keepFolderSetting} Setting in ${where} is not a Drive folder ID: 10 to 128 letters, digits, dashes or underscores`,
      `Copy the folder ID from the folder's Drive address into ${where} as ${example}.`,
    );
  return {
    ok: true,
    value: { name: keepFolderSetting, value, layer: "user", from: where },
  };
}

type AccountSetting<N extends string> = {
  readonly name: N;
  readonly value: string;
  readonly layer: "user";
  readonly from: string;
};

const accountPattern = /^[^\s@]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+$/u;

export function accountOf(value: unknown): string | undefined {
  return typeof value === "string" && accountPattern.test(value)
    ? value
    : undefined;
}

function accountQuestion(setting: string, text: string): Question {
  return {
    setting,
    text,
    allowed: "one Google account's email address",
    secret: false,
    parse(value) {
      const account = accountOf(value);
      return account === undefined
        ? { ok: false, cause: "it is not one email address" }
        : { ok: true, value: account };
    },
  };
}

export const studioAccountQuestion = accountQuestion(
  "studio-account",
  "Which Google account owns your NotebookLM Notebooks?",
);

export const keepAccountQuestion = accountQuestion(
  "keep-account",
  "Which Google account should own the Keep folder?",
);

function resolveAccount<N extends string>(
  setting: {
    readonly name: N;
    readonly example: string;
    readonly rerun: string;
  },
  userLayer: unknown,
  where: string,
): Parsed<AccountSetting<N>> {
  const { name, example, rerun } = setting;
  const value = fieldOf(userLayer, name);
  if (value === undefined)
    return refuse(
      `The ${name} Setting is not set in the user Layer at ${where}`,
      `Add ${example} to ${where}, then run ${rerun}.`,
    );
  const account = accountOf(value);
  if (account === undefined)
    return refuse(
      `The ${name} Setting in ${where} is not a Google account: one email address`,
      `Write the Google account's email address into ${where} as ${example}.`,
    );
  return {
    ok: true,
    value: { name, value: account, layer: "user", from: where },
  };
}

export function resolveKeepAccount(
  userLayer: unknown,
  where: string,
): Parsed<AccountSetting<"keep-account">> {
  return resolveAccount(
    {
      name: "keep-account",
      example:
        '{ "keep-account": "<the Google account that owns the keep-folder>" }',
      rerun: "this command again",
    },
    userLayer,
    where,
  );
}

export const studioAccountSetting = {
  name: "studio-account",
  example:
    '{ "studio-account": "<the Google account that owns your Notebooks>" }',
  rerun: "agent-content-studio doctor",
} as const;

export function resolveStudioAccount(
  userLayer: unknown,
  where: string,
): Parsed<AccountSetting<"studio-account">> {
  return resolveAccount(studioAccountSetting, userLayer, where);
}
