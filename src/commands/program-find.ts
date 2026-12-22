import { isAbsolute } from "node:path";
import { boundary } from "agent-cli-kernel";
import { unknownCause } from "../doctor/rules.ts";
import type { ProgramFound, ProgramRun } from "../doctor/rules.ts";
import { programExit } from "./program-exit.ts";

export type ProgramFind = (run: ProgramRun) => Promise<ProgramFound>;

const limit = { milliseconds: 10_000, said: "10-second time limit" };

export async function findFromMise(
  root: string,
  run: ProgramRun,
  misePath: string | null,
  tool: string,
): Promise<ProgramFound> {
  if (misePath === null) return { kind: "not-found" };
  const command = `mise which ${tool}`;
  const untold = (cause: string): ProgramFound => ({
    kind: "could-not-tell",
    cause: `${tool} is not on PATH, and Content Studio cannot tell whether mise has it: ${cause}`,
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
  if (exit.exitCode !== 0) return { kind: "not-found" };
  const path = exit.stdout.trim();
  return isAbsolute(path)
    ? { kind: "found", path }
    : untold(`${command} printed no absolute path`);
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

export function keepFind(find: ProgramFind): ProgramFind {
  let found: Promise<ProgramFound> | undefined;
  return (run) => (found ??= find(run));
}
