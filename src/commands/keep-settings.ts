import { join } from "node:path";
import {
  type RootedFileResult,
  readRootedFile,
} from "agent-cli-kernel/rooted-file";
import { parseStrictJson } from "../catalogue/strict-text.ts";
import { resolveKeepAccount, resolveKeepSetting } from "../settings/rules.ts";

type UserLayer =
  | { readonly kind: "read"; readonly value: unknown }
  | { readonly kind: "unreadable"; readonly cause: string }
  | { readonly kind: "unopened"; readonly cause: string };

const userLayerLimitBytes = 64 * 1024;

function readUserLayer(stateRoot: string): UserLayer {
  let read: RootedFileResult;
  try {
    read = readRootedFile(stateRoot, "settings.json", userLayerLimitBytes);
  } catch (error) {
    const code: unknown = Reflect.get(Object(error), "code");
    return {
      kind: "unopened",
      cause: typeof code === "string" ? code : String(error),
    };
  }
  if (read.kind === "missing") return { kind: "read", value: undefined };
  if (read.kind === "refused") return { kind: "unopened", cause: read.reason };
  const bytes = read.bytes;
  const parsed = parseStrictJson(bytes);
  return parsed.kind === "ok"
    ? { kind: "read", value: parsed.value }
    : { kind: "unreadable", cause: parsed.cause.message };
}

export function keepSettingsFromState(stateRoot: string) {
  const where = join(stateRoot, "settings.json");
  const userLayer = readUserLayer(stateRoot);
  if (userLayer.kind === "unopened") {
    const unopened = {
      ok: false,
      cause: `The user Layer at ${where} cannot be read (${userLayer.cause})`,
      repair: `Give your user read permission on ${where} (or move it aside), then run this command again.`,
    } as const;
    return [unopened, unopened] as const;
  }
  if (userLayer.kind === "unreadable") {
    const unreadable = {
      ok: false,
      cause: `The user Layer at ${where} is not UTF-8 JSON (${userLayer.cause})`,
      repair: `Rewrite ${where} as a JSON object such as { "keep-folder": "<the ID of a Drive folder you own>" }, then run this command again.`,
    } as const;
    return [unreadable, unreadable] as const;
  }
  return [
    resolveKeepSetting(userLayer.value, where),
    resolveKeepAccount(userLayer.value, where),
  ] as const;
}
