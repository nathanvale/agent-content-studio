import { boundary } from "agent-cli-kernel";
import { studioSignInChecks } from "../studio/sign-in-checks.ts";
import { localSignIn } from "../shared/local-sign-in.ts";
import type { LocalSignIn } from "../shared/local-sign-in.ts";
import { studioSignInFix } from "../studio/sign-in-fix.ts";
import { studioAccountFromState } from "./keep-settings.ts";
import { keepFind } from "./program-find.ts";
import type { ProgramFind } from "./program-find.ts";
import { programStart } from "./program-start.ts";
import type { Wiring } from "./wiring.ts";

type Environment = Readonly<Record<string, string | undefined>>;

function programEnvironment(environment: Environment): Record<string, string> {
  return {
    ...Object.fromEntries(
      Object.entries(environment).flatMap(([key, value]) =>
        value === undefined ? [] : [[key, value]],
      ),
    ),
    NOTEBOOKLM_DISABLE_HEADLESS_REFRESH: "1",
  };
}

export function studioSignInChecksFor(
  stateRoot: string,
  find: ProgramFind,
  limits: {
    readonly timeoutMilliseconds: number;
    readonly signInMilliseconds?: number;
  } = { timeoutMilliseconds: 10_000 },
  environment: Environment = process.env,
  screen: LocalSignIn = localSignIn(environment, process.platform),
): Wiring["checks"] {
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
                environment: programEnvironment(environment),
              }),
              now: () => Date.now(),
              limitMilliseconds: limits.signInMilliseconds ?? 600_000,
            }),
          }
        : {
            kind: "elsewhere",
            cause: screen.cause,
          },
      nlm: async (args, timeoutMilliseconds) => {
        const path = await nlm(inspect);
        if (path === null) return { notInstalled: true };
        const ran = await inspect({
          executable: boundary.path(path),
          args,
          environment: programEnvironment(environment),
          timeoutMilliseconds,
          outputLimitBytes: 65_536,
          shutdownMilliseconds: 2_000,
        });
        if (ran.kind === "not-started")
          return { notStarted: `${ran.code}: ${ran.message}` };
        if (ran.outputTruncated) return { unfinished: "truncated" };
        if (!ran.terminationConfirmed) return { unfinished: "unconfirmed" };
        return {
          exitCode: ran.exitCode,
          stdout: ran.stdout,
          stderr: ran.stderr,
        };
      },
      timeoutMilliseconds: limits.timeoutMilliseconds,
    });
  };
}
