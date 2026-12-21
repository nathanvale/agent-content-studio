import { boundary } from "agent-cli-kernel";
import type { ProgramResult } from "agent-cli-kernel";
import { programDetails } from "agent-cli-kernel/addons/programs";
import type { ProgramEnding, StartProgram } from "../doctor/rules.ts";
import { removeAccounts } from "../shared/account-text.ts";
import type { ProgramFind } from "./program-find.ts";

export function programEnding(
  program: string,
  ran: ProgramResult,
): ProgramEnding {
  if (ran.kind === "not-started")
    return {
      kind: "unconfirmed",
      cause: `${program} did not start: ${removeAccounts(ran.message)}`,
    };
  if (!ran.terminationConfirmed)
    return {
      kind: "unconfirmed",
      cause: `${program} left a process running after it ended.`,
    };
  if (programDetails(ran)?.timedOut !== false) return { kind: "timed-out" };
  if (ran.exitCode === null)
    return {
      kind: "unconfirmed",
      cause: `${program} was stopped by a signal.`,
    };
  return {
    kind: "exited",
    exitCode: ran.exitCode,
    stdout: ran.stdout,
    stderr: ran.stderr,
    truncated: ran.outputTruncated,
  };
}

export function programStart(program: {
  readonly name: string;
  readonly find: ProgramFind;
  readonly environment?: Record<string, string>;
}): StartProgram {
  const { name, find, environment } = program;
  return async (change, args, { timeoutMilliseconds, input }) => {
    const path = await find(change);
    if (path === null)
      return { kind: "unconfirmed", cause: `${name} is not installed.` };
    return programEnding(
      name,
      await change({
        executable: boundary.path(path),
        args,
        ...(environment === undefined ? {} : { environment }),
        ...(input === undefined ? {} : { input }),
        timeoutMilliseconds,
        outputLimitBytes: 1_048_576,
        shutdownMilliseconds: 10_000,
      }),
    );
  };
}
