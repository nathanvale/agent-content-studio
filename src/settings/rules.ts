import type { Question } from "../doctor/rules.ts";
import type { ReadableFolderSetting } from "../keep/rules.ts";
import {
  fieldOf,
  packFields,
  packSha256Of,
  parsePackFormat,
  unknownFieldOf,
} from "../pack/rules.ts";
import type { PackReference, Parsed, Refused } from "../pack/rules.ts";

export type SettingRead =
  | { readonly ok: true; readonly value: string }
  | (Refused & { readonly applicability: "setup" | "person" });

type SettingName = "language" | "format" | "length" | "focus";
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
  readonly kind: "audio";
  readonly reference: PackReference;
  readonly sha256: string;
  readonly settings: Readonly<Partial<Record<SettingName, string>>>;
};

export type ArchetypeRecord = {
  readonly name: string;
  readonly version: number | null;
  readonly privateSha256?: string;
};

export type PackRecord = {
  readonly private?: true;
  readonly reference: PackReference;
  readonly sha256: string | null;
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
  readonly archetypes: readonly [ArchetypeRecord, ...ArchetypeRecord[]];
  readonly packs: readonly PackRecord[];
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
  readonly archetypeVersion: number;
  readonly packReferences: readonly PackReference[];
  readonly names: readonly SettingName[];
};

export const audioOverviewSettings: KindSettings = {
  archetype: "audio-overview",
  archetypeVersion: 1,
  packReferences: ["audio-overview@1"],
  names: ["language", "format", "length", "focus"],
};

export const infographicSettings: KindSettings = {
  archetype: "infographic",
  archetypeVersion: 1,
  packReferences: [],
  names: [],
};

export const memeImageSettings: KindSettings = {
  archetype: "meme-image",
  archetypeVersion: 1,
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

export function parsePack(raw: unknown, kind: KindSettings): Parsed<Pack> {
  const header = parsePackFormat(raw);
  if (!header.ok) return header;
  const { reference } = header.value;
  const unknownField = unknownFieldOf(raw, packFields);
  if (unknownField !== undefined) {
    const field = JSON.stringify(unknownField);
    return refuse(
      `Pack ${reference} has the field ${field}, which packFormat ${String(knownPackFormat)} does not have`,
      `Remove ${field} from Pack ${reference}; a Pack holds only ${packFields.join(", ")}.`,
    );
  }
  const settings = parsePackSettings(reference, fieldOf(raw, "settings"), kind);
  if (!settings.ok) return settings;
  return {
    ok: true,
    value: {
      kind: "audio",
      reference,
      sha256: packSha256Of(raw),
      settings: settings.value,
    },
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
): Parsed<ResolvedSetting> {
  const fromProfile = profile?.settings[name];
  if (profile !== null && fromProfile !== undefined)
    return {
      ok: true,
      value: {
        name,
        value: fromProfile,
        layer: "run",
        from: `profile ${profile.name}`,
      },
    };
  const defining = packs.filter((pack) => pack.settings[name] !== undefined);
  const first = defining[0];
  if (first !== undefined) {
    const firstValue = first.settings[name];
    const conflict = defining.find(
      (pack) => pack.settings[name] !== firstValue,
    );
    if (conflict !== undefined)
      return refuse(
        `Packs ${first.reference} and ${conflict.reference} disagree on Setting ${name}`,
        `Keep one Pack for ${name}, or give both Packs the same ${name}.`,
      );
    if (firstValue !== undefined)
      return {
        ok: true,
        value: {
          name,
          value: firstValue,
          layer: "pack",
          from: first.reference,
        },
      };
  }
  return {
    ok: true,
    value: {
      name,
      value: declarations[name].fallback,
      layer: "declared-default",
      from: `${kind.archetype} Setting declaration`,
    },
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
  for (const reference of [...new Set(kind.packReferences)].toSorted()) {
    const pack = packFor(reference, packs, kind);
    if (!pack.ok) return pack;
    composed.push(pack.value);
  }
  const values: ResolvedSetting[] = [];
  for (const name of kind.names) {
    const resolved = resolveOne(name, composed, profile, kind);
    if (!resolved.ok) return resolved;
    values.push(resolved.value);
  }
  return {
    ok: true,
    value: {
      archetypes: [{ name: kind.archetype, version: kind.archetypeVersion }],
      packs: composed.map((pack) => ({
        reference: pack.reference,
        sha256: pack.sha256,
      })),
      profile: profile?.name ?? null,
      values,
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

export function readableFolderIsKeepFolderRefusal(
  setting: ReadableFolderSetting,
  where: string,
): Refused {
  return refuse(
    `The ${setting} Setting in ${where} is the same Drive folder as the ${keepFolderSetting} Setting`,
    `Set ${setting} in ${where} to a separate Drive folder ID so readable copies stay apart from sealed Keep copies, then run this command again.`,
  );
}

export function resolveReadableFolderSetting<N extends ReadableFolderSetting>(
  setting: N,
  userLayer: unknown,
  where: string,
): Parsed<{
  readonly name: N;
  readonly value: string;
  readonly layer: "user";
  readonly from: string;
} | null> {
  const example = `{ "${setting}": "<the ID of a Drive folder for readable copies>" }`;
  const value = fieldOf(userLayer, setting);
  if (value === undefined) return { ok: true, value: null };
  if (typeof value !== "string" || !driveFolderPattern.test(value))
    return refuse(
      `The ${setting} Setting in ${where} is not a Drive folder ID: 10 to 128 letters, digits, dashes or underscores`,
      `Copy the folder ID from the folder's Drive address into ${where} as ${example}.`,
    );
  if (value === fieldOf(userLayer, keepFolderSetting))
    return readableFolderIsKeepFolderRefusal(setting, where);
  return {
    ok: true,
    value: { name: setting, value, layer: "user", from: where },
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
