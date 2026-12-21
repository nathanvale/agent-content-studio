import { isAbsolute } from "node:path";
import { boundary } from "agent-cli-kernel";
import { programDetails } from "agent-cli-kernel/addons/programs";
import type { ProgramRun } from "../doctor/rules.ts";

export type ProgramFind = (run: ProgramRun) => Promise<string | null>;

export async function findFromMise(
  root: string,
  run: ProgramRun,
  misePath: string | null,
  tool: string,
): Promise<string | null> {
  if (misePath === null) return null;
  const ran = await run({
    executable: boundary.path(misePath),
    args: ["which", tool],
    workingFolder: boundary.path(root),
    timeoutMilliseconds: 10_000,
    outputLimitBytes: 1_048_576,
    shutdownMilliseconds: 2_000,
  });
  if (
    ran.kind !== "ran" ||
    !ran.terminationConfirmed ||
    programDetails(ran)?.timedOut !== false ||
    ran.outputTruncated ||
    ran.exitCode !== 0
  )
    return null;
  const path = ran.stdout.trim();
  return isAbsolute(path) ? path : null;
}

export function programFind(
  root: string,
  misePath: string | null,
  tool: string,
): ProgramFind {
  return async (run) =>
    Bun.which(tool) ?? (await findFromMise(root, run, misePath, tool));
}

export function keepFind(find: ProgramFind): ProgramFind {
  let found: Promise<string | null> | undefined;
  return (run) => (found ??= find(run));
}
