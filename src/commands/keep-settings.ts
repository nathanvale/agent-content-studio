import { join } from "node:path";
import {
  type RootedFileResult,
  type RootedRefusal,
  readRootedFile,
} from "agent-cli-kernel/rooted-file";
import { parseStrictJson } from "../catalogue/strict-text.ts";
import { resolveKeepAccount, resolveKeepSetting } from "../settings/rules.ts";

type UserLayer =
  | { readonly kind: "read"; readonly value: unknown }
  | { readonly kind: "unreadable"; readonly cause: string }
  | { readonly kind: "unopened"; readonly cause: string }
  | { readonly kind: "refused"; readonly reason: RootedRefusal["reason"] };

const userLayerLimitBytes = 64 * 1024;

export function readSettingsLayer(stateRoot: string): UserLayer {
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
  if (read.kind === "refused") return { kind: "refused", reason: read.reason };
  const bytes = read.bytes;
  const parsed = parseStrictJson(bytes);
  return parsed.kind === "ok"
    ? { kind: "read", value: parsed.value }
    : { kind: "unreadable", cause: parsed.cause.message };
}

function refusedRepair(reason: RootedRefusal["reason"], where: string): string {
  switch (reason) {
    case "over-limit":
      return `Shrink ${where} to at most ${String(userLayerLimitBytes / 1024)} KiB, then run this command again.`;
    case "symbolic-link":
    case "hard-link":
    case "linked-folder":
    case "not-regular":
    case "parent-step":
    case "outside-root":
      return `Replace ${where} with a regular file (not a link or a folder), then run this command again.`;
    default: {
      const unhandled: never = reason;
      return unhandled;
    }
  }
}

export function keepSettingsFromState(stateRoot: string) {
  const where = join(stateRoot, "settings.json");
  const userLayer = readSettingsLayer(stateRoot);
  if (userLayer.kind === "unopened") {
    const unopened = {
      ok: false,
      cause: `The user Layer at ${where} cannot be read (${userLayer.cause})`,
      repair: `Give your user read permission on ${where} (or move it aside), then run this command again.`,
    } as const;
    return [unopened, unopened] as const;
  }
  if (userLayer.kind === "refused") {
    const refused = {
      ok: false,
      cause: `The user Layer at ${where} cannot be read (${userLayer.reason})`,
      repair: refusedRepair(userLayer.reason, where),
    } as const;
    return [refused, refused] as const;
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
