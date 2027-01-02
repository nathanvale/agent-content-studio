import { join } from "node:path";
import type { RootedRefusal } from "agent-cli-kernel/rooted-file";
import { parseStrictJson } from "../shared/strict-text.ts";
import { setupCommand } from "../doctor/rules.ts";
import { fieldOf } from "../pack/rules.ts";
import type { Parsed } from "../pack/rules.ts";
import type { ReadableFolderSetting } from "../keep/rules.ts";
import {
  resolveKeepAccount,
  resolveKeepSetting,
  resolveReadableFolderSetting,
  resolveStudioAccount,
  studioAccountSetting,
} from "../settings/rules.ts";
import type { SettingRead } from "../settings/rules.ts";
import { settingsOf } from "../setup/rules.ts";
import { readBytes } from "../shared/read-bytes.ts";

type UserLayer =
  | { readonly kind: "read"; readonly value: unknown }
  | { readonly kind: "unreadable" }
  | Extract<
      ReturnType<typeof readBytes>,
      { readonly kind: "locked" | "unopened" }
    >
  | { readonly kind: "refused"; readonly reason: RootedRefusal["reason"] };

const userLayerLimitBytes = 64 * 1024;

export function readSettingsLayer(stateRoot: string): UserLayer {
  const read = readBytes(stateRoot, "settings.json", userLayerLimitBytes);
  if (read.kind === "locked" || read.kind === "unopened") return read;
  if (read.kind === "missing") return { kind: "read", value: undefined };
  if (read.kind === "refused") return { kind: "refused", reason: read.reason };
  const bytes = read.bytes;
  const parsed = parseStrictJson(bytes);
  return parsed.kind === "ok"
    ? { kind: "read", value: parsed.value }
    : { kind: "unreadable" };
}

type RepairWords = { readonly example: string; readonly rerun: string };

const keepWords: RepairWords = {
  example: '{ "keep-folder": "<the ID of a Drive folder you own>" }',
  rerun: "this command again",
};

function refusedRepair(
  reason: RootedRefusal["reason"],
  where: string,
  rerun: string,
): string {
  switch (reason) {
    case "over-limit":
      return `Shrink ${where} to at most ${String(userLayerLimitBytes / 1024)} KiB, then run ${rerun}.`;
    case "symbolic-link":
    case "hard-link":
    case "linked-folder":
    case "not-regular":
    case "parent-step":
    case "outside-root":
      return `Replace ${where} with a regular file (not a link or a folder), then run ${rerun}.`;
    default: {
      const unhandled: never = reason;
      return unhandled;
    }
  }
}

export function settingsLayerFrom(
  stateRoot: string,
  words: RepairWords,
): Parsed<{ readonly settings: unknown; readonly where: string }> {
  const where = join(stateRoot, "settings.json");
  const userLayer = readSettingsLayer(stateRoot);
  switch (userLayer.kind) {
    case "unopened":
      return {
        ok: false,
        cause: `The user Layer at ${where} cannot be read (${userLayer.code})`,
        repair: `Check the path ${where} and its disk, then run ${words.rerun}.`,
      };
    case "locked":
      return {
        ok: false,
        cause: `The user Layer at ${where} cannot be read (${userLayer.code})`,
        repair: `Give your user read permission on ${where} (or move it aside), then run ${words.rerun}.`,
      };
    case "refused":
      return {
        ok: false,
        cause: `The user Layer at ${where} cannot be read (${userLayer.reason})`,
        repair: refusedRepair(userLayer.reason, where, words.rerun),
      };
    case "unreadable":
      return {
        ok: false,
        cause: `The user Layer at ${where} is not UTF-8 JSON`,
        repair: `Rewrite ${where} as a JSON object such as ${words.example}, then run ${words.rerun}.`,
      };
    case "read":
      return settingsOf(userLayer.value) === undefined
        ? {
            ok: false,
            cause: `The user Layer at ${where} is not a JSON object`,
            repair: `Rewrite ${where} as a JSON object such as ${words.example}, then run ${words.rerun}.`,
          }
        : { ok: true, value: { settings: userLayer.value, where } };
    default: {
      const unhandled: never = userLayer;
      return unhandled;
    }
  }
}

export function keepSettingsFromState(stateRoot: string) {
  const layer = settingsLayerFrom(stateRoot, keepWords);
  if (!layer.ok) return [layer, layer] as const;
  const { settings, where } = layer.value;
  return [
    resolveKeepSetting(settings, where),
    resolveKeepAccount(settings, where),
  ] as const;
}

function settingRead(
  resolved: Parsed<{ readonly value: string }>,
  unusable: {
    readonly applicability: "setup" | "person";
    readonly repair: string;
  },
): SettingRead {
  return resolved.ok
    ? { ok: true, value: resolved.value.value }
    : { ok: false, cause: resolved.cause, ...unusable };
}

function accountRead(
  resolved: Parsed<{ readonly value: string }>,
  flag: string,
): SettingRead {
  return settingRead(resolved, {
    applicability: "setup",
    repair: `Run ${setupCommand} ${flag}`,
  });
}

export function keepCheckSettings(stateRoot: string): {
  readonly folder: SettingRead;
  readonly folderUnset: boolean;
  readonly account: SettingRead;
} {
  const layer = settingsLayerFrom(stateRoot, keepWords);
  if (!layer.ok) {
    const unusable = { ...layer, applicability: "person" } as const;
    return { folder: unusable, folderUnset: false, account: unusable };
  }
  const { settings, where } = layer.value;
  const folderUnset = fieldOf(settings, "keep-folder") === undefined;
  return {
    folderUnset,
    folder: settingRead(
      resolveKeepSetting(settings, where),
      folderUnset
        ? {
            applicability: "setup",
            repair: `Let Setup make a Keep folder and save its ID in the keep-folder Setting: run ${setupCommand}`,
          }
        : {
            applicability: "person",
            repair: `Correct the keep-folder Setting in ${where}, or remove it from that file so Setup makes a new folder, then run ${setupCommand}`,
          },
    ),
    account: accountRead(
      resolveKeepAccount(settings, where),
      "--keep-account <the Google account that owns the keep-folder>",
    ),
  };
}

export function readableFolderFromState(
  stateRoot: string,
  setting: ReadableFolderSetting,
): Parsed<{
  readonly where: string;
  readonly folder: string | null;
}> {
  const layer = settingsLayerFrom(stateRoot, keepWords);
  if (!layer.ok) return layer;
  const resolved = resolveReadableFolderSetting(
    setting,
    layer.value.settings,
    layer.value.where,
  );
  if (!resolved.ok) return resolved;
  return {
    ok: true,
    value: {
      where: layer.value.where,
      folder: resolved.value?.value ?? null,
    },
  };
}

export function studioAccountFromState(stateRoot: string): SettingRead {
  const layer = settingsLayerFrom(stateRoot, studioAccountSetting);
  if (!layer.ok) return { ...layer, applicability: "person" };
  return accountRead(
    resolveStudioAccount(layer.value.settings, layer.value.where),
    "--studio-account <the Google account that owns your Notebooks>",
  );
}
