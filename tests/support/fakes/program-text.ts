import { readFileSync } from "node:fs";
import type { ProgramExit } from "../../../src/doctor/rules.ts";
import { fieldOf } from "../../../src/settings/rules.ts";

export type HandMade = {
  readonly args: readonly string[];
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
};

export function programOutputs(
  paths: readonly string[],
): (name: string) => HandMade {
  const outputs = paths.map((path) =>
    fieldOf(JSON.parse(readFileSync(path, "utf8")), "outputs"),
  );
  return (name) => {
    const raw = outputs
      .map((each) => fieldOf(each, name))
      .find((each) => each !== undefined);
    const [args, exitCode, stdout, stderr] = [
      "args",
      "exitCode",
      "stdout",
      "stderr",
    ].map((key) => fieldOf(raw, key));
    if (
      !Array.isArray(args) ||
      !args.every((arg) => typeof arg === "string") ||
      (typeof exitCode !== "number" && exitCode !== null) ||
      typeof stdout !== "string" ||
      typeof stderr !== "string"
    )
      throw new Error(
        `The hand-made ${name} output has no args, exitCode, stdout and stderr.`,
      );
    return { args, exitCode, stdout, stderr };
  };
}

export function programExitOf({
  exitCode,
  stdout,
  stderr,
}: HandMade): ProgramExit {
  return exitCode === null
    ? { kind: "timed-out" }
    : { kind: "exited", exitCode, stdout, stderr };
}
