import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { boundary } from "agent-cli-kernel";
import { parseStrictJson } from "../catalogue/strict-text.ts";
import { DriveKeep } from "../drive/keep.ts";
import { resolveKeepSetting } from "../settings/rules.ts";
import type { Ports } from "../shared/ports.ts";

type KeepFiles = Parameters<
  ConstructorParameters<typeof DriveKeep>[0]["stage"]
>[0];

type UserLayer =
  | { readonly kind: "read"; readonly value: unknown }
  | { readonly kind: "unreadable"; readonly cause: string };

function readUserLayer(where: string): UserLayer {
  let bytes: Uint8Array;
  try {
    bytes = readFileSync(where);
  } catch (error) {
    if (Reflect.get(Object(error), "code") === "ENOENT")
      return { kind: "read", value: undefined };
    throw error;
  }
  const parsed = parseStrictJson(bytes);
  return parsed.kind === "ok"
    ? { kind: "read", value: parsed.value }
    : { kind: "unreadable", cause: parsed.cause.message };
}

function stage(files: KeepFiles) {
  const root = mkdtempSync(join(tmpdir(), "agent-content-studio-keep-"));
  const paths = new Map<string, string>();
  for (const file of files) {
    const local = join(root, file.path);
    mkdirSync(dirname(local), { recursive: true });
    writeFileSync(local, file.bytes);
    paths.set(file.path, local);
  }
  return Promise.resolve({
    paths,
    release: () => rm(root, { recursive: true, force: true }),
  });
}

export function driveKeepFor(
  stateRoot: string,
  gogPath: string | null,
): Ports["keep"] {
  const where = join(stateRoot, "settings.json");
  return {
    kind: "per-run",
    module: "drive",
    make(inspect) {
      const userLayer = readUserLayer(where);
      if (userLayer.kind === "unreadable")
        return {
          ok: false,
          cause: `The user Layer at ${where} is not UTF-8 JSON (${userLayer.cause})`,
          repair: `Rewrite ${where} as a JSON object such as { "keep-folder": "<the ID of a Drive folder you own>" }, then run this command again.`,
        };
      const folder = resolveKeepSetting(userLayer.value, where);
      if (!folder.ok) return folder;
      if (gogPath === null)
        return {
          ok: false,
          cause: "The Keep Port runs gog, and gog is not on PATH",
          repair:
            "Install gog, sign it in with gog auth add <your Google account> --services drive, then run this command again.",
        };
      const executable = boundary.path(gogPath);
      return {
        ok: true,
        value: new DriveKeep({
          folder: folder.value.value,
          gog: async (args) => {
            const ran = await inspect({
              executable,
              args,
              timeoutMilliseconds: 300_000,
              outputLimitBytes: 4_194_304,
              shutdownMilliseconds: 2_000,
            });
            return {
              exitCode: ran.outputTruncated ? null : ran.exitCode,
              stdout: ran.stdout,
              stderr: ran.outputTruncated
                ? "gog wrote more output than the Keep Port reads"
                : ran.stderr,
            };
          },
          stage,
        }),
      };
    },
  };
}
