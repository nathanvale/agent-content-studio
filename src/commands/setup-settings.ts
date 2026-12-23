import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { writeRootedFile } from "agent-cli-kernel/rooted-file";
import type { RootedWriteResult } from "agent-cli-kernel/rooted-file";
import type { FixEnding, FixSetting } from "../doctor/rules.ts";
import { fieldOf } from "../settings/rules.ts";
import { settingsOf } from "../setup/rules.ts";
import { readSettingsLayer } from "./keep-settings.ts";

const settingsFile = "settings.json";

export function settingsLayerOf(
  stateRoot: string,
):
  | { readonly kind: "read"; readonly value: Record<string, unknown> }
  | { readonly kind: "unreadable"; readonly cause: string } {
  const layer = readSettingsLayer(stateRoot);
  const value = layer.kind === "read" ? settingsOf(layer.value) : undefined;
  return value === undefined
    ? {
        kind: "unreadable",
        cause: `The user Settings file at ${join(stateRoot, settingsFile)} cannot be read as a JSON object (${layer.kind}), so Setup cannot check or write a value.`,
      }
    : { kind: "read", value };
}

type SettingsSave =
  | { readonly kind: "saved" }
  | { readonly kind: "unreadable"; readonly cause: string }
  | { readonly kind: "unwritten"; readonly reason: string };

export function writeSettings(
  stateRoot: string,
  changesOf: (stored: Record<string, unknown>) => ReadonlyMap<string, string>,
): SettingsSave {
  const fresh = settingsLayerOf(stateRoot);
  if (fresh.kind === "unreadable") return fresh;
  const changes = changesOf(fresh.value);
  if (changes.size === 0) return { kind: "saved" };
  mkdirSync(stateRoot, { recursive: true });
  const wrote = writeRootedFile(
    stateRoot,
    settingsFile,
    new TextEncoder().encode(
      `${JSON.stringify({ ...fresh.value, ...Object.fromEntries(changes) }, null, 2)}\n`,
    ),
  );
  return wrote.kind === "written" && settingsMatch(stateRoot, changes)
    ? { kind: "saved" }
    : { kind: "unwritten", reason: unwrittenReason(wrote) };
}

function unwrittenReason(wrote: RootedWriteResult): string {
  switch (wrote.kind) {
    case "written":
      return "it was written, and reading it back gave another value";
    case "missing":
      return "its folder is missing";
    case "refused":
    case "failed":
    case "unconfirmed":
      return wrote.message.replace(/\.$/, "");
    default: {
      const unhandled: never = wrote;
      return unhandled;
    }
  }
}

function settingsMatch(
  stateRoot: string,
  written: ReadonlyMap<string, string>,
): boolean {
  const back = readSettingsLayer(stateRoot);
  return [...written].every(
    ([setting, value]) =>
      back.kind === "read" && fieldOf(back.value, setting) === value,
  );
}

type SavedSetting =
  | { readonly kind: "saved"; readonly setting: FixSetting }
  | Extract<FixEnding, { readonly kind: "person" | "unconfirmed" }>;

export function writeMissingSetting(
  stateRoot: string,
  found: { readonly setting: FixSetting; readonly value: string },
): SavedSetting {
  const { setting, value } = found;
  let alreadySet = false;
  const save = writeSettings(stateRoot, (stored) => {
    alreadySet = fieldOf(stored, setting) !== undefined;
    return new Map(alreadySet ? [] : [[setting, value]]);
  });
  switch (save.kind) {
    case "unreadable":
      return { kind: "unconfirmed", cause: save.cause };
    case "unwritten":
      return {
        kind: "unconfirmed",
        cause: `The user Settings file did not take the ${setting} Setting (${save.reason}).`,
      };
    case "saved":
      return alreadySet
        ? {
            kind: "person",
            said: `The ${setting} Setting was already set, so Setup left it alone.`,
            signIns: "go-on",
          }
        : { kind: "saved", setting };
    default: {
      const unhandled: never = save;
      return unhandled;
    }
  }
}
