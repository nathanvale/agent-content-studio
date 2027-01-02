import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sleepsAndSays, startedPipe } from "../program-ready.ts";
import { testFolder } from "../test-folder.ts";
import { studioSignInOutput } from "./studio-checks.ts";
import type { SignInOutput, StartOutput } from "./studio-checks.ts";

type SignInStep = {
  readonly output: StartOutput;
  readonly sleepSeconds?: number;
  readonly leaves?: SignInOutput;
};

export function fakeNlm(script: {
  readonly check: SignInOutput;
  readonly profiles?: StartOutput;
  readonly signIn?: SignInStep;
}) {
  const root = testFolder("studio-nlm-");
  const path = (name: string) => join(root, name);
  const answered = (file: string, name: SignInOutput | StartOutput) => {
    const { stdout, exitCode } = studioSignInOutput(name);
    writeFileSync(path(`${file}.out`), stdout);
    writeFileSync(path(`${file}.code`), String(exitCode));
    return `cat "${path(`${file}.out`)}"; exit "$(cat "${path(`${file}.code`)}")"`;
  };
  const step = script.signIn ?? { output: "sign-in-done" };
  const leaves =
    step.leaves === undefined
      ? ""
      : (() => {
          answered("left", step.leaves);
          return `cp "${path("left.out")}" "${path("check.out")}"; cp "${path("left.code")}" "${path("check.code")}"; `;
        })();
  const waits =
    step.sleepSeconds === undefined
      ? ""
      : sleepsAndSays(
          startedPipe(root),
          path("browser.pid"),
          step.sleepSeconds,
        );
  writeFileSync(
    path("nlm"),
    [
      "#!/bin/sh",
      `printf '%s\\n' "$*" >> "${path("calls")}"`,
      'case "$*" in',
      `  "--version") echo "nlm version 0.20.3" ;;`,
      `  "login --check") ${answered("check", script.check)} ;;`,
      `  "config get auth.default_profile") ${answered("profile", "default-profile")} ;;`,
      `  "login profile list") ${answered("profiles", script.profiles ?? "profiles-none")} ;;`,
      `  "login") ${waits}${leaves}${answered("signed", step.output)} ;;`,
      '  *) echo "the fake nlm has no answer for $*" >&2; exit 64 ;;',
      "esac",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  const read = (name: string) =>
    existsSync(path(name)) ? readFileSync(path(name), "utf8").trim() : "";
  return {
    root,
    nlm: path("nlm"),
    calls: () => read("calls").split("\n"),
    browserPid: () => Number(read("browser.pid")),
  };
}
