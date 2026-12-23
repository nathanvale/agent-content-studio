import { boundary } from "agent-cli-kernel";
import type { ProgramResult } from "agent-cli-kernel";
import type { ProgramEnding, StartProgram } from "../doctor/rules.ts";
import { programExit } from "./program-exit.ts";
import type { ProgramFind } from "./program-find.ts";

export function programEnding(
  program: string,
  ran: ProgramResult,
): ProgramEnding {
  const exit = programExit(ran);
  switch (exit.kind) {
    case "exited":
      return { ...exit, truncated: false };
    case "cut-short":
      return { ...exit, kind: "exited", truncated: true };
    case "timed-out":
      return exit;
    case "signalled":
      return {
        kind: "unconfirmed",
        cause: `${program} was stopped by a signal.`,
      };
    case "left-running":
      return {
        kind: "unconfirmed",
        cause: `${program} left a process running after it ended.`,
      };
    case "unstopped":
      return {
        kind: "unconfirmed",
        cause: `${program} did not finish within its time limit, and a process it started could not be stopped.`,
      };
    case "not-started":
      return {
        kind: "not-started",
        cause: `${program} did not start: ${exit.reason}`,
        repair: "Repair what that names.",
      };
    default: {
      const unhandled: never = exit;
      return unhandled;
    }
  }
}

export function programStart(program: {
  readonly name: string;
  readonly find: ProgramFind;
  readonly environment?: Record<string, string>;
}): StartProgram {
  const { name, find, environment } = program;
  return async (change, args, { timeoutMilliseconds, input }) => {
    const found = await find(change);
    if (found.kind === "not-found")
      return {
        kind: "not-started",
        cause: `${name} is not installed.`,
        repair: `Install ${name}.`,
      };
    if (found.kind === "could-not-tell")
      return {
        kind: "not-started",
        cause: `${found.cause}.`,
        repair: `Repair what that names, or install ${name}.`,
      };
    return programEnding(
      name,
      await change({
        executable: boundary.path(found.path),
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
