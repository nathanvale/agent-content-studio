import { boundary } from "agent-cli-kernel";
import { studioSignInChecks } from "../studio/sign-in-checks.ts";
import { studioAccountFromState } from "./keep-settings.ts";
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
  nlmPath: string | null = Bun.which("nlm"),
  limits: { readonly timeoutMilliseconds: number } = {
    timeoutMilliseconds: 10_000,
  },
  environment: Environment = process.env,
): Wiring["checks"] {
  return (inspect) =>
    studioSignInChecks({
      account: studioAccountFromState(stateRoot),
      nlm:
        nlmPath === null
          ? null
          : async (args, timeoutMilliseconds) => {
              const ran = await inspect({
                executable: boundary.path(nlmPath),
                args,
                environment: programEnvironment(environment),
                timeoutMilliseconds,
                outputLimitBytes: 65_536,
                shutdownMilliseconds: 2_000,
              });
              if (ran.kind === "not-started")
                return { notStarted: `${ran.code}: ${ran.message}` };
              if (ran.outputTruncated) return { unfinished: "truncated" };
              if (!ran.terminationConfirmed)
                return { unfinished: "unconfirmed" };
              return {
                exitCode: ran.exitCode,
                stdout: ran.stdout,
                stderr: ran.stderr,
              };
            },
      timeoutMilliseconds: limits.timeoutMilliseconds,
    });
}
