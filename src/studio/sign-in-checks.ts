import { doctorCommand, setupCommand, unknownReport } from "../doctor/rules.ts";
import type { Check, CheckReport } from "../doctor/rules.ts";
import { studioChecks } from "./rules.ts";

type ProgramExit =
  | { readonly notStarted: string }
  | { readonly unfinished: "truncated" | "unconfirmed" }
  | {
      readonly exitCode: number | null;
      readonly stdout: string;
      readonly stderr: string;
    };

type CheckTools = {
  readonly nlm:
    | ((
        args: readonly string[],
        timeoutMilliseconds: number,
      ) => Promise<ProgramExit>)
    | null;
  readonly timeoutMilliseconds: number;
};

const sessionCheck = ["login", "--check"];
const named = "nlm login --check";
const signInRepair = `Sign in to NotebookLM, then run setup again: ${setupCommand}`;
const expiredAnswers = ["Credentials have expired"];
const signedOutAnswers = ["No saved credentials found", "Profile not found"];
const offlineAnswers = [
  "Could not verify NotebookLM credentials",
  "Could not reach NotebookLM",
];

function waitFor(cause: string): CheckReport {
  return {
    status: "unknown",
    cause,
    repair: {
      applicability: "wait",
      action: `Wait a minute and check that this Mac is online, then run ${doctorCommand}`,
    },
  };
}

function personFix(cause: string, action: string): CheckReport {
  return { status: "fail", cause, repair: { applicability: "person", action } };
}

function said(stdout: string, answers: readonly string[]): boolean {
  const flat = stdout.replaceAll(/\s+/g, " ");
  return answers.some((answer) => flat.includes(answer));
}

function reportOf(exit: ProgramExit, limit: number): CheckReport {
  if ("notStarted" in exit)
    return waitFor(`nlm did not start: ${exit.notStarted}`);
  if ("unfinished" in exit)
    return unknownReport(
      exit.unfinished === "truncated"
        ? `${named} wrote more output than the Studio Port reads, so its answer is cut short.`
        : `${named} left a process running after it exited, so the Studio Port cannot trust its answer.`,
    );
  if (exit.exitCode === null)
    return waitFor(
      `${named} did not finish within its ${String(limit / 1000)}-second time limit.`,
    );
  if (exit.exitCode === 0 && said(exit.stdout, ["Authentication valid"]))
    return {
      status: "pass",
      cause:
        "NotebookLM accepts the saved sign-in of nlm's default NotebookLM profile. The check writes nothing of its own; nlm rewrites only its own saved sign-in cache while checking, and nothing changes in NotebookLM.",
      repair: null,
    };
  if (exit.exitCode === 2 && said(exit.stdout, expiredAnswers))
    return personFix(
      "NotebookLM no longer accepts the saved sign-in of nlm's default NotebookLM profile: it expired.",
      signInRepair,
    );
  if (exit.exitCode === 2 && said(exit.stdout, signedOutAnswers))
    return personFix(
      "nlm has no saved NotebookLM sign-in for its default NotebookLM profile.",
      signInRepair,
    );
  if (exit.exitCode === 2 && said(exit.stdout, offlineAnswers))
    return waitFor(
      "nlm could not reach NotebookLM to check the saved sign-in.",
    );
  return unknownReport(
    `${named} exited ${String(exit.exitCode)} without a sign-in answer.`,
  );
}

export function studioSignInChecks(tools: CheckTools): readonly Check[] {
  const { nlm, timeoutMilliseconds } = tools;
  return studioChecks(async (signal) => {
    if (nlm === null)
      return personFix(
        "nlm is not on PATH, so the Studio Port cannot reach NotebookLM.",
        `Install nlm (the notebooklm-mcp-cli package), then run setup again: ${setupCommand}`,
      );
    if (signal.aborted)
      return waitFor(`${named} did not start, because the run stopped first.`);
    return reportOf(
      await nlm(sessionCheck, timeoutMilliseconds),
      timeoutMilliseconds,
    );
  });
}
