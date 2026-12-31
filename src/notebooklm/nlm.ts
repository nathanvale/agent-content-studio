import type { FoundProgramExit } from "../doctor/rules.ts";
import { unknownCause } from "../doctor/rules.ts";
import { causeIn } from "./answers.ts";

export type Nlm = (
  args: readonly string[],
  timeoutMilliseconds: number,
) => Promise<FoundProgramExit>;

export function textOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function causeOf(
  exit: FoundProgramExit,
  args: readonly string[],
  timeoutMilliseconds: number,
): string {
  const command = `nlm ${args.slice(0, 2).join(" ")}`;
  if (exit.kind === "not-found") return "nlm is not on PATH";
  if (exit.kind !== "exited")
    return unknownCause(exit, {
      program: "nlm",
      command,
      reader: "Content Studio",
      timeLimit: `${String(timeoutMilliseconds / 1000)}-second time limit`,
    });
  const said =
    exit.exitCode === 0 ? undefined : causeIn(exit.stdout, exit.stderr);
  return said === undefined
    ? `${command} exited ${String(exit.exitCode)} with no answer Content Studio can read`
    : `${command} said: ${said}`;
}

export async function endOf(
  nlm: Nlm,
  args: readonly string[],
  timeoutMilliseconds: number,
): Promise<FoundProgramExit> {
  try {
    return await nlm(args, timeoutMilliseconds);
  } catch (error) {
    return { kind: "could-not-tell", cause: textOf(error) };
  }
}
