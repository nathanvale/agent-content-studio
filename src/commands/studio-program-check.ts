import { stripVTControlCharacters } from "node:util";
import { boundary } from "agent-cli-kernel";
import {
  timeoutText,
  unknownCause,
  unknownFind,
  unknownReport,
} from "../doctor/rules.ts";
import type { CheckReport, ProgramRun } from "../doctor/rules.ts";
import { isPinned } from "../notebooklm/answers.ts";
import { nlmVersion } from "../notebooklm/jobs.ts";
import { removeAccounts } from "../shared/account-text.ts";
import type { Environment } from "./program-environment.ts";
import { programExit } from "./program-exit.ts";
import type { ProgramFind } from "./program-find.ts";
import { nlmEnvironmentFrom } from "./studio-wiring.ts";
import type { Wiring } from "./wiring.ts";

const defaultMilliseconds = 10_000;
const printedLimit = 120;
const installRepair = {
  applicability: "person",
  action: "Run mise install in this repository",
} as const;

function cleanLine(text: string): string {
  return removeAccounts(stripVTControlCharacters(text))
    .replaceAll(/\s+/gu, " ")
    .trim()
    .slice(0, printedLimit);
}

async function checkPinnedNlm(input: {
  readonly inspect: ProgramRun;
  readonly find: ProgramFind;
  readonly environment: ReturnType<typeof nlmEnvironmentFrom>;
  readonly timeoutMilliseconds: number;
  readonly signal: AbortSignal;
}): Promise<CheckReport> {
  const { inspect, find, environment, timeoutMilliseconds, signal } = input;
  if (signal.aborted)
    return unknownReport(
      "Checking nlm --version did not start, because the run stopped first.",
    );
  const found = await find(inspect);
  if (found.kind === "not-found")
    return {
      status: "fail",
      cause: `nlm could not be found; Content Studio needs nlm ${nlmVersion}.`,
      repair: installRepair,
    };
  if (found.kind === "could-not-tell")
    return unknownFind(`${found.cause}.`, "nlm");
  const exit = programExit(
    await inspect({
      executable: boundary.path(found.path),
      args: ["--version"],
      environment,
      timeoutMilliseconds,
      outputLimitBytes: 65_536,
      shutdownMilliseconds: 2_000,
    }),
  );
  if (exit.kind !== "exited")
    return unknownReport(
      `${unknownCause(exit, {
        program: "nlm",
        command: "nlm --version",
        reader: "Doctor",
        timeLimit: `${timeoutText(timeoutMilliseconds)} time limit`,
      })}.`,
    );
  if (exit.exitCode !== 0) {
    const said = cleanLine(exit.stderr) || cleanLine(exit.stdout);
    return unknownReport(
      `nlm --version exited ${String(exit.exitCode)}${said === "" ? " and printed no reason" : `: ${said}`}.`,
    );
  }
  if (isPinned(exit.stdout, nlmVersion))
    return {
      status: "pass",
      cause: `nlm ${nlmVersion} runs, from ${found.path}.`,
      repair: null,
    };
  const printed = cleanLine(exit.stdout);
  return {
    status: "fail",
    cause: `nlm at ${found.path} printed ${printed === "" ? "no version" : JSON.stringify(printed)}, and Content Studio needs nlm ${nlmVersion}.`,
    repair: installRepair,
  };
}

export function studioProgramCheckFor(
  find: ProgramFind,
  limits: { readonly timeoutMilliseconds: number } = {
    timeoutMilliseconds: defaultMilliseconds,
  },
  environment: Environment = process.env,
): Wiring["checks"] {
  const nlmEnvironment = nlmEnvironmentFrom(environment);
  return (inspect) => [
    {
      id: "studio.program.pinned",
      requires: [],
      look: (signal) =>
        checkPinnedNlm({
          inspect,
          find,
          environment: nlmEnvironment,
          timeoutMilliseconds: limits.timeoutMilliseconds,
          signal,
        }),
    },
  ];
}
