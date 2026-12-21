import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { writeRootedFile } from "agent-cli-kernel/rooted-file";
import type { FixEnding } from "../doctor/rules.ts";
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
  const value =
    layer.kind === "read" ? settingsOf(layer.value, new Map()) : undefined;
  return value === undefined
    ? {
        kind: "unreadable",
        cause: `The user Settings file at ${join(stateRoot, settingsFile)} cannot be read as a JSON object (${layer.kind}), so Setup cannot check or write a value.`,
      }
    : { kind: "read", value };
}

export async function writeSettings(
  stateRoot: string,
  settings: Record<string, unknown>,
) {
  await mkdir(stateRoot, { recursive: true });
  return writeRootedFile(
    stateRoot,
    settingsFile,
    new TextEncoder().encode(`${JSON.stringify(settings, null, 2)}\n`),
  );
}

export function settingsMatch(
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
  | { readonly kind: "saved"; readonly setting: string }
  | Extract<FixEnding, { readonly kind: "person" | "unconfirmed" }>;

export async function writeMissingSetting(
  stateRoot: string,
  found: { readonly setting: string; readonly value: string },
): Promise<SavedSetting> {
  const { setting, value } = found;
  const fresh = settingsLayerOf(stateRoot);
  if (fresh.kind === "unreadable")
    return { kind: "unconfirmed", cause: fresh.cause };
  if (fieldOf(fresh.value, setting) !== undefined)
    return {
      kind: "person",
      said: `The ${setting} Setting was already set, so Setup left it alone.`,
      signIns: "go-on",
    };
  const wrote = await writeSettings(stateRoot, {
    ...fresh.value,
    [setting]: value,
  });
  return wrote.kind === "written" &&
    settingsMatch(stateRoot, new Map([[setting, value]]))
    ? { kind: "saved", setting }
    : {
        kind: "unconfirmed",
        cause: `The user Settings file did not take the ${setting} Setting (${wrote.kind}).`,
      };
}
