import {
  doctorCommand,
  setupCommand,
  unknownCause,
  unknownFind,
  unknownReport,
} from "../doctor/rules.ts";
import type { CheckReport, FoundProgramExit } from "../doctor/rules.ts";
import type { SettingRead } from "../settings/rules.ts";
import type { SignInPort } from "../shared/ports.ts";
import type { SignInState } from "./rules.ts";
import {
  accountIn,
  otherAccountRepair,
  signInReplaceText,
} from "./sign-in-text.ts";

export type SignInQuestion = {
  readonly account: SettingRead;
  readonly nlm: (
    args: readonly string[],
    timeoutMilliseconds: number,
  ) => Promise<FoundProgramExit>;
  readonly timeoutMilliseconds: number;
};

type SignInAnswer =
  | SignInState
  | { readonly kind: "unproved"; readonly report: CheckReport };

const nlmPackage = "nlm (the notebooklm-mcp-cli package)";
const sessionCheck = ["login", "--check"];
export const signInCheckText = "nlm login --check";
export const signedInText =
  "NotebookLM accepts the saved sign-in of nlm's default NotebookLM profile";
const expiredAnswers = ["Credentials have expired", "Authentication expired"];
const signedOutAnswers = ["No saved credentials found", "Profile not found"];
const unverifiedAnswers = [
  "Could not verify NotebookLM credentials",
  "Could not reach NotebookLM",
];

export function waitFor(cause: string): CheckReport {
  return {
    status: "unknown",
    cause,
    repair: {
      applicability: "wait",
      action: `Wait a minute and check that this Mac is online, then run ${doctorCommand}`,
    },
  };
}

export function personFix(cause: string, action: string): CheckReport {
  return { status: "fail", cause, repair: { applicability: "person", action } };
}

function unproved(report: CheckReport): SignInAnswer {
  return { kind: "unproved", report };
}

function said(stdout: string, answers: readonly string[]): boolean {
  const flat = stdout.replaceAll(/\s+/g, " ");
  return answers.some((answer) => flat.includes(answer));
}

function acceptedAnswer(stdout: string, account: string): SignInAnswer {
  const printed = accountIn(stdout);
  if (printed === undefined)
    return unproved(
      unknownReport(
        `${signedInText}, but nlm printed no account the Studio Port can read, so it cannot tell whether that is the studio-account Setting's account. Run nlm login --force to sign nlm in again so that it can save the account; that replaces the saved sign-in of that profile.`,
      ),
    );
  if (printed.toLowerCase() !== account.toLowerCase())
    return unproved(
      personFix(
        `${signedInText}, but nlm saved it for a different account, not the studio-account Setting's account. ${signInReplaceText}.`,
        otherAccountRepair,
      ),
    );
  return { kind: "signed-in", account: printed };
}

function unreadReport(
  exit: Exclude<FoundProgramExit, { readonly kind: "exited" }>,
  limit: number,
): CheckReport {
  if (exit.kind === "not-found")
    return personFix(
      "nlm is not on PATH, so the Studio Port cannot reach NotebookLM.",
      `Install ${nlmPackage}, then run setup again: ${setupCommand}`,
    );
  const cause = `${unknownCause(exit, {
    program: "nlm",
    command: signInCheckText,
    reader: "the Studio Port",
    timeLimit: `${String(limit / 1000)}-second time limit`,
  })}.`;
  if (exit.kind === "could-not-tell") return unknownFind(cause, nlmPackage);
  return exit.kind === "timed-out" ? waitFor(cause) : unknownReport(cause);
}

export async function askSignIn(
  question: SignInQuestion,
): Promise<SignInAnswer> {
  const { account, nlm, timeoutMilliseconds } = question;
  if (!account.ok)
    return unproved({
      status: "fail",
      cause: account.cause,
      repair: {
        applicability: account.applicability,
        action: account.repair,
      },
    });
  const exit = await nlm(sessionCheck, timeoutMilliseconds);
  if (exit.kind !== "exited")
    return unproved(unreadReport(exit, timeoutMilliseconds));
  if (exit.exitCode === 0 && said(exit.stdout, ["Authentication valid"]))
    return acceptedAnswer(exit.stdout, account.value);
  if (exit.exitCode === 2) {
    if (said(exit.stdout, expiredAnswers)) return { kind: "expired" };
    if (said(exit.stdout, signedOutAnswers)) return { kind: "signed-out" };
    if (said(exit.stdout, unverifiedAnswers))
      return unproved(
        waitFor(
          "nlm could not verify the saved sign-in with NotebookLM: this Mac may be offline, or NotebookLM gave no clear answer.",
        ),
      );
  }
  return unproved(
    unknownReport(
      `${signInCheckText} exited ${String(exit.exitCode)} without a sign-in answer.`,
    ),
  );
}

export function studioSignIn(question: SignInQuestion): SignInPort {
  return {
    async check() {
      const answer = await askSignIn(question);
      if (answer.kind !== "unproved") return answer;
      const { cause, repair } = answer.report;
      throw new Error(
        [cause.replace(/\.$/, ""), repair?.action].join(". ").trim(),
      );
    },
  };
}
