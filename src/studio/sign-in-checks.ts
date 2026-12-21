import { doctorCommand, setupCommand, unknownReport } from "../doctor/rules.ts";
import type { Check, CheckReport, Fix } from "../doctor/rules.ts";
import type { SettingRead } from "../settings/rules.ts";
import { removeAccounts } from "../shared/account-text.ts";
import { studioChecks } from "./rules.ts";
import {
  accountIn,
  otherAccountRepair,
  signInReplaceText,
} from "./sign-in-text.ts";

type ProgramExit =
  | { readonly notInstalled: true }
  | { readonly notStarted: string }
  | { readonly unfinished: "truncated" | "unconfirmed" }
  | {
      readonly exitCode: number | null;
      readonly stdout: string;
      readonly stderr: string;
    };

type CheckTools = {
  readonly account: SettingRead;
  readonly nlm: (
    args: readonly string[],
    timeoutMilliseconds: number,
  ) => Promise<ProgramExit>;
  readonly timeoutMilliseconds: number;
  readonly signIn:
    | { readonly kind: "here"; readonly fix: Fix }
    | { readonly kind: "elsewhere"; readonly cause: string };
};

const sessionCheck = ["login", "--check"];
const named = "nlm login --check";
const accepted =
  "NotebookLM accepts the saved sign-in of nlm's default NotebookLM profile";
const expiredAnswers = ["Credentials have expired", "Authentication expired"];
const signedOutAnswers = ["No saved credentials found", "Profile not found"];
const unverifiedAnswers = [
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

function signInNeeded(
  cause: string,
  signIn: CheckTools["signIn"],
): CheckReport {
  return signIn.kind === "here"
    ? {
        status: "fail",
        cause,
        repair: {
          applicability: "setup",
          action: `Run ${setupCommand}, which opens a browser on this Mac for the person to sign in to NotebookLM as the studio-account Setting's account. ${signInReplaceText}`,
        },
      }
    : personFix(
        cause,
        `Run ${setupCommand} at this Mac's own screen, or through screen sharing, to sign in to NotebookLM: ${signIn.cause}`,
      );
}

function said(stdout: string, answers: readonly string[]): boolean {
  const flat = stdout.replaceAll(/\s+/g, " ");
  return answers.some((answer) => flat.includes(answer));
}

function acceptedReport(stdout: string, account: string): CheckReport {
  const printed = accountIn(stdout);
  if (printed === undefined)
    return unknownReport(
      `${accepted}, but nlm printed no account the Studio Port can read, so it cannot tell whether that is the studio-account Setting's account. Run nlm login --force to sign nlm in again so that it can save the account; that replaces the saved sign-in of that profile.`,
    );
  if (printed.toLowerCase() !== account.toLowerCase())
    return personFix(
      `${accepted}, but nlm saved it for a different account, not the studio-account Setting's account. ${signInReplaceText}.`,
      otherAccountRepair,
    );
  return {
    status: "pass",
    cause: `${accepted}, which nlm saved for the studio-account Setting's account. The check writes nothing of its own; nlm rewrites only its own saved sign-in cache while checking, and nothing changes in NotebookLM.`,
    repair: null,
  };
}

function reportOf(
  exit: ProgramExit,
  account: string,
  limit: number,
  signIn: CheckTools["signIn"],
): CheckReport {
  if ("notInstalled" in exit)
    return personFix(
      "nlm is not on PATH, so the Studio Port cannot reach NotebookLM.",
      `Install nlm (the notebooklm-mcp-cli package), then run setup again: ${setupCommand}`,
    );
  if ("notStarted" in exit)
    return waitFor(`nlm did not start: ${removeAccounts(exit.notStarted)}`);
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
    return acceptedReport(exit.stdout, account);
  if (exit.exitCode === 2 && said(exit.stdout, expiredAnswers))
    return signInNeeded(
      "NotebookLM no longer accepts the saved sign-in of nlm's default NotebookLM profile: it expired.",
      signIn,
    );
  if (exit.exitCode === 2 && said(exit.stdout, signedOutAnswers))
    return signInNeeded(
      "nlm has no saved NotebookLM sign-in for its default NotebookLM profile.",
      signIn,
    );
  if (exit.exitCode === 2 && said(exit.stdout, unverifiedAnswers))
    return waitFor(
      "nlm could not verify the saved sign-in with NotebookLM: this Mac may be offline, or NotebookLM gave no clear answer.",
    );
  return unknownReport(
    `${named} exited ${String(exit.exitCode)} without a sign-in answer.`,
  );
}

export function studioSignInChecks(tools: CheckTools): readonly Check[] {
  const { account, nlm, timeoutMilliseconds, signIn } = tools;
  return studioChecks(
    async (signal) => {
      if (!account.ok)
        return {
          status: "fail",
          cause: account.cause,
          repair: {
            applicability: account.applicability,
            action: account.repair,
          },
        };
      if (signal.aborted)
        return waitFor(
          `${named} did not start, because the run stopped first.`,
        );
      return reportOf(
        await nlm(sessionCheck, timeoutMilliseconds),
        account.value,
        timeoutMilliseconds,
        signIn,
      );
    },
    signIn.kind === "here" ? signIn.fix : undefined,
  );
}
