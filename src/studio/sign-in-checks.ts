import { setupCommand } from "../doctor/rules.ts";
import type { Check, CheckReport, Fix } from "../doctor/rules.ts";
import { studioChecks } from "./rules.ts";
import {
  signedInText,
  askSignIn,
  personFix,
  signInCheckText,
  waitFor,
} from "./sign-in-answer.ts";
import type { SignInQuestion } from "./sign-in-answer.ts";
import { signInReplaceText } from "./sign-in-text.ts";

type CheckTools = SignInQuestion & {
  readonly signIn:
    | { readonly kind: "here"; readonly fix: Fix }
    | { readonly kind: "elsewhere"; readonly cause: string };
};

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

export function studioSignInChecks(tools: CheckTools): readonly Check[] {
  const { signIn } = tools;
  return studioChecks(
    async (signal) => {
      if (tools.account.ok && signal.aborted)
        return waitFor(
          `${signInCheckText} did not start, because the run stopped first.`,
        );
      const answer = await askSignIn(tools);
      switch (answer.kind) {
        case "signed-in":
          return {
            status: "pass",
            cause: `${signedInText}, which nlm saved for the studio-account Setting's account. The check writes nothing of its own; nlm rewrites only its own saved sign-in cache while checking, and nothing changes in NotebookLM.`,
            repair: null,
          };
        case "expired":
          return signInNeeded(
            "NotebookLM no longer accepts the saved sign-in of nlm's default NotebookLM profile: it expired.",
            signIn,
          );
        case "signed-out":
          return signInNeeded(
            "nlm has no saved NotebookLM sign-in for its default NotebookLM profile.",
            signIn,
          );
        case "unproved":
          return answer.report;
        default: {
          const unhandled: never = answer;
          return unhandled;
        }
      }
    },
    signIn.kind === "here" ? signIn.fix : undefined,
  );
}
