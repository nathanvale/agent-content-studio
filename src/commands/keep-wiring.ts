import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { boundary } from "agent-cli-kernel";
import { writeRootedFile } from "agent-cli-kernel/rooted-file";
import { DriveKeep } from "../drive/keep.ts";
import { keepSettingsFromState } from "./keep-settings.ts";
import type { Ports } from "../shared/ports.ts";

type KeepFiles = Parameters<
  ConstructorParameters<typeof DriveKeep>[0]["stage"]
>[0];

function stage(files: KeepFiles) {
  const root = mkdtempSync(join(tmpdir(), "agent-content-studio-keep-"));
  const paths = new Map<string, string>();
  const release = () => rm(root, { recursive: true, force: true });
  try {
    for (const file of files) {
      if (isAbsolute(file.path) || file.path.split(/[\\/]/).includes(".."))
        throw new Error(
          `${file.path} is not a relative path inside the Keep stage`,
        );
      const local = join(root, file.path);
      mkdirSync(dirname(local), { recursive: true });
      const written = writeRootedFile(root, file.path, file.bytes);
      if (written.kind !== "written")
        throw new Error(
          written.kind === "missing"
            ? `${local} has no folder to write into`
            : written.message,
        );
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
  const settings = () => keepSettingsFromState(stateRoot);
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
          if (ran.kind === "not-started")
            return {
              exitCode: null,
              stdout: "",
              stderr: `gog did not start (${ran.code}): ${ran.message}`,
            };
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
