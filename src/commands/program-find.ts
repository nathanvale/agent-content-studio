import { isAbsolute, join } from "node:path";
import { boundary } from "agent-cli-kernel";
import { unknownCause } from "../doctor/rules.ts";
import type { ProgramFound, ProgramRun } from "../doctor/rules.ts";
import { removeAccounts } from "../shared/account-text.ts";
import { programExit } from "./program-exit.ts";

export type ProgramFind = (run: ProgramRun) => Promise<ProgramFound>;

const limit = { milliseconds: 10_000, said: "10-second time limit" };

function hasNone(line: string, tool: string): boolean {
  const said = line.replace(/^mise ERROR /, "");
  return said.startsWith(`${tool} is not a mise bin`);
}

async function miseWhich(
  root: string,
  run: ProgramRun,
  misePath: string | null,
  tool: string,
  untoldPrefix: string,
): Promise<ProgramFound> {
  if (misePath === null) return { kind: "not-found" };
  const command = `mise which ${tool}`;
  const untold = (cause: string): ProgramFound => ({
    kind: "could-not-tell",
    cause: `${untoldPrefix}: ${cause}`,
  });
  const exit = programExit(
    await run({
      executable: boundary.path(misePath),
      args: ["which", tool],
      workingFolder: boundary.path(root),
      timeoutMilliseconds: limit.milliseconds,
      outputLimitBytes: 1_048_576,
      shutdownMilliseconds: 2_000,
    }),
  );
  if (exit.kind !== "exited")
    return untold(
      unknownCause(exit, {
        program: "mise",
        command,
        reader: "Content Studio",
        timeLimit: limit.said,
      }),
    );
  if (exit.exitCode !== 0) {
    const lines = Bun.stripANSI(exit.stderr).trim().split("\n");
    if (lines.some((line) => hasNone(line, tool))) return { kind: "not-found" };
    const said = removeAccounts(lines[0] ?? "")
      .trim()
      .replace(/\.$/, "");
    return untold(
      `${command} exited ${String(exit.exitCode)}${said === "" ? " and printed no reason" : `: ${said}`}`,
    );
  }
  const path = exit.stdout.trim();
  return isAbsolute(path)
    ? { kind: "found", path }
    : untold(`${command} printed no absolute path`);
}

export function findFromMise(
  root: string,
  run: ProgramRun,
  misePath: string | null,
  tool: string,
): Promise<ProgramFound> {
  return miseWhich(
    root,
    run,
    misePath,
    tool,
    `${tool} is not on PATH, and Content Studio cannot tell whether mise has it`,
  );
}

export function programFind(
  root: string,
  misePath: string | null,
  tool: string,
): ProgramFind {
  return async (run) => {
    const path = Bun.which(tool);
    return path === null
      ? await findFromMise(root, run, misePath, tool)
      : { kind: "found", path };
  };
}

export function pinnedProgramFind(
  root: string,
  misePath: string | null,
  tool: string,
): ProgramFind {
  return async (run) => {
    const fromMise = await miseWhich(
      root,
      run,
      misePath,
      tool,
      `Content Studio cannot tell whether mise has ${tool}`,
    );
    if (fromMise.kind !== "not-found") return fromMise;
    const path = Bun.which(tool);
    return path === null ? { kind: "not-found" } : { kind: "found", path };
  };
}

const defaultCredentialsFolder = join("/", "usr", "local", "bin");

export function findCredentials(
  searchPath: string | undefined,
  otherFolder = defaultCredentialsFolder,
): string | null {
  const onPath =
    searchPath === undefined || searchPath === ""
      ? null
      : Bun.which("credentials", { PATH: searchPath });
  if (onPath !== null) return onPath;
  return otherFolder === ""
    ? null
    : Bun.which("credentials", { PATH: otherFolder });
}

export function keepFind(find: ProgramFind): ProgramFind {
  let found: Promise<ProgramFound> | undefined;
  return (run) => (found ??= find(run));
}
