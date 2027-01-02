import { boundary } from "agent-cli-kernel";
import { studioSignIn } from "../studio/sign-in-answer.ts";
import type { SignInQuestion } from "../studio/sign-in-answer.ts";
import { studioSignInChecks } from "../studio/sign-in-checks.ts";
import type { ProgramRun } from "../doctor/rules.ts";
import type { Ports } from "../shared/ports.ts";
import { localSignIn } from "../shared/local-sign-in.ts";
import type { LocalSignIn } from "../shared/local-sign-in.ts";
import { studioSignInFix } from "../studio/sign-in-fix.ts";
import { studioAccountFromState } from "./keep-settings.ts";
import { programEnvironment } from "./program-environment.ts";
import type { Environment } from "./program-environment.ts";
import { keepFind } from "./program-find.ts";
import type { ProgramFind } from "./program-find.ts";
import { programExit } from "./program-exit.ts";
import { programStart } from "./program-start.ts";
import type { Wiring } from "./wiring.ts";

const defaultMilliseconds = 10_000;

export function nlmEnvironmentFrom(environment: Environment) {
  return programEnvironment(environment, {
    NOTEBOOKLM_DISABLE_HEADLESS_REFRESH: "1",
    NOTEBOOKLM_COOKIES: undefined,
  });
}

function nlmThrough(
  inspect: ProgramRun,
  nlm: ProgramFind,
  environment: ReturnType<typeof nlmEnvironmentFrom>,
): SignInQuestion["nlm"] {
  return async (args, timeoutMilliseconds) => {
    const found = await nlm(inspect);
    if (found.kind !== "found") return found;
    return programExit(
      await inspect({
        executable: boundary.path(found.path),
        args,
        environment,
        timeoutMilliseconds,
        outputLimitBytes: 65_536,
        shutdownMilliseconds: 2_000,
      }),
    );
  };
}

export function studioSignInFor(
  stateRoot: string,
  find: ProgramFind,
  limits: { readonly timeoutMilliseconds: number } = {
    timeoutMilliseconds: defaultMilliseconds,
  },
  environment: Environment = process.env,
): Ports["signIn"] {
  return {
    kind: "per-run",
    module: "notebooklm",
    make: (inspect) =>
      studioSignIn({
        account: studioAccountFromState(stateRoot),
        nlm: nlmThrough(inspect, find, nlmEnvironmentFrom(environment)),
        timeoutMilliseconds: limits.timeoutMilliseconds,
      }),
  };
}

export function studioSignInChecksFor(
  stateRoot: string,
  find: ProgramFind,
  limits: {
    readonly timeoutMilliseconds: number;
    readonly signInMilliseconds?: number;
  } = { timeoutMilliseconds: defaultMilliseconds },
  environment: Environment = process.env,
  screen: LocalSignIn = localSignIn(environment, process.platform),
): Wiring["checks"] {
  const nlmEnvironment = nlmEnvironmentFrom(environment);
  return (inspect) => {
    const account = studioAccountFromState(stateRoot);
    const nlm = keepFind(find);
    return studioSignInChecks({
      account,
      signIn: screen.ok
        ? {
            kind: "here",
            fix: studioSignInFix({
              account,
              start: programStart({
                name: "nlm login",
                find: nlm,
                environment: nlmEnvironment,
              }),
              now: () => Date.now(),
              limitMilliseconds: limits.signInMilliseconds ?? 600_000,
            }),
          }
        : {
            kind: "elsewhere",
            cause: screen.cause,
          },
      nlm: nlmThrough(inspect, nlm, nlmEnvironment),
      timeoutMilliseconds: limits.timeoutMilliseconds,
    });
  };
}
