import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { boundary } from "agent-cli-kernel";
import { parseStrictJson } from "../catalogue/strict-text.ts";
import { DriveKeep } from "../drive/keep.ts";
import { resolveKeepAccount, resolveKeepSetting } from "../settings/rules.ts";
import type { Ports } from "../shared/ports.ts";

type KeepFiles = Parameters<
  ConstructorParameters<typeof DriveKeep>[0]["stage"]
>[0];

type UserLayer =
  | { readonly kind: "read"; readonly value: unknown }
  | { readonly kind: "unreadable"; readonly cause: string }
  | { readonly kind: "unopened"; readonly cause: string };

function readUserLayer(where: string): UserLayer {
  let bytes: Uint8Array;
  try {
    bytes = readFileSync(where);
  } catch (error) {
    const code: unknown = Reflect.get(Object(error), "code");
    if (code === "ENOENT") return { kind: "read", value: undefined };
    return {
      kind: "unopened",
      cause: typeof code === "string" ? code : String(error),
    };
  }
  const parsed = parseStrictJson(bytes);
  return parsed.kind === "ok"
    ? { kind: "read", value: parsed.value }
    : { kind: "unreadable", cause: parsed.cause.message };
}

function stage(files: KeepFiles) {
  const root = mkdtempSync(join(tmpdir(), "agent-content-studio-keep-"));
  const paths = new Map<string, string>();
  const release = () => rm(root, { recursive: true, force: true });
  try {
    for (const file of files) {
      const local = join(root, file.path);
      mkdirSync(dirname(local), { recursive: true });
      writeFileSync(local, file.bytes);
      paths.set(file.path, local);
    }
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    return Promise.reject(
      error instanceof Error ? error : new Error(String(error)),
    );
  }
  return Promise.resolve({ paths, release });
}

export function driveKeepFor(
  stateRoot: string,
  gogPath: string | null = Bun.which("gog"),
): Ports["keep"] {
  const where = join(stateRoot, "settings.json");
  const settings = () => {
    const userLayer = readUserLayer(where);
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
  };
  return {
    kind: "per-run",
    module: "drive",
    settings,
    make(programs) {
      const [folder, account] = settings();
      if (!folder.ok) return folder;
      if (gogPath === null)
        return {
          ok: false,
          cause: "The Keep Port runs gog, and gog is not on PATH",
          repair:
            "Install gog, sign it in with gog auth add <your Google account> --services drive, then run this command again.",
        };
      const executable = boundary.path(gogPath);
      const through =
        (start: typeof programs.inspect) => async (args: readonly string[]) => {
          const ran = await start({
            executable,
            args,
            timeoutMilliseconds: 300_000,
            outputLimitBytes: 4_194_304,
            shutdownMilliseconds: 2_000,
          });
          const unfinished = ran.outputTruncated
            ? "gog wrote more output than the Keep Port reads"
            : ran.terminationConfirmed
              ? undefined
              : "gog left a process running after it exited, so the Keep Port cannot trust its answer";
          return {
            exitCode: unfinished === undefined ? ran.exitCode : null,
            stdout: ran.stdout,
            stderr: unfinished ?? ran.stderr,
          };
        };
      return {
        ok: true,
        value: new DriveKeep({
          folder: folder.value.value,
          account: account.ok
            ? { ok: true, value: account.value.value }
            : account,
          gog: through(programs.inspect),
          write: through(programs.write),
          stage,
        }),
      };
    },
  };
}
