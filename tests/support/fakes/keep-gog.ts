import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sleepsAndSays, startedPipe } from "../program-ready.ts";
import { testFolder } from "../test-folder.ts";
import { keepCheckOutput } from "./keep-checks-gog.ts";

type Script = {
  readonly status?: string;
  readonly check?: string;
  readonly credentialSet?: string;
  readonly signIn?: string;
  readonly signInLeaves?: string;
  readonly signInSleeps?: number;
  readonly remote?: string;
  readonly search?: string;
  readonly made?: string;
  readonly unlisted?: true;
  readonly madeSleeps?: number;
  readonly folder?: string;
};

export function fakeKeepGog(script: Script = {}) {
  const root = testFolder("keep-gog-");
  const path = (name: string) => join(root, name);
  const pipe = startedPipe(root);
  const store = (role: string, fixture: string) => {
    const { exitCode, stdout, stderr } = keepCheckOutput(fixture);
    writeFileSync(path(`${role}.out`), stdout);
    writeFileSync(path(`${role}.err`), stderr);
    writeFileSync(path(`${role}.code`), String(exitCode));
  };
  const say = (role: string) =>
    `cat "${path(`${role}.out`)}"; cat "${path(`${role}.err`)}" >&2; exit "$(cat "${path(`${role}.code`)}")"`;
  const answers = (role: string, fixture: string) => {
    store(role, fixture);
    return say(role);
  };
  const becomes = (role: string, fixture: string, by: string) => {
    store(`${role}-next`, fixture);
    if (keepCheckOutput(by).exitCode !== 0) return "";
    return ["out", "err", "code"]
      .map(
        (part) =>
          `cp "${path(`${role}-next.${part}`)}" "${path(`${role}.${part}`)}"; `,
      )
      .join("");
  };
  const sleeps = (seconds: number | undefined) =>
    seconds === undefined
      ? ""
      : sleepsAndSays(pipe, path("child.pid"), seconds);
  store("search-made", "folder-search-one");
  writeFileSync(
    path("gog"),
    [
      "#!/bin/sh",
      `printf '%s\\n' "$*" >> "${path("calls")}"`,
      `printf '%s|' "$GOG_CLIENT" "$GOG_ACCESS_TOKEN" "$GOG_AUTH_MODE" "$GOG_GOOGLE_API_BASE_URL" "$GOG_HOME" >> "${path("environment")}"; echo >> "${path("environment")}"`,
      'case "$*" in',
      `  *"auth status"*) ${answers("status", script.status ?? "auth-status")} ;;`,
      `  *"auth credentials list"*) ${answers("clients", "auth-credentials-list")} ;;`,
      `  *"auth credentials set"*) cat > "${path("handed")}"; ${becomes("status", "auth-status", script.credentialSet ?? "credential-set")}${answers("set", script.credentialSet ?? "credential-set")} ;;`,
      `  *"auth list --check"*) ${answers("check", script.check ?? "auth-list-check")} ;;`,
      `  *"auth list"*) ${answers("list", "auth-list")} ;;`,
      `  *"auth add"*"--remote"*) ${answers("remote", script.remote ?? "remote-start")} ;;`,
      `  *"auth add"*) ${sleeps(script.signInSleeps)}${script.signInLeaves === undefined ? "" : becomes("check", script.signInLeaves, script.signIn ?? "sign-in-done")}${answers("sign-in", script.signIn ?? "sign-in-done")} ;;`,
      `  *"drive search"*) if [ -e "${path("made")}" ]${script.unlisted === true ? " && false" : ""}; then ${say("search-made")}; fi; ${answers("search", script.search ?? "folder-search-none")} ;;`,
      `  *"drive mkdir"*) : > "${path("made")}"; ${sleeps(script.madeSleeps)}${answers("mkdir", script.made ?? "folder-made")} ;;`,
      `  *"drive get"*) ${answers("folder", script.folder ?? "drive-get-folder")} ;;`,
      '  *) echo "the fake gog has no answer for $*" >&2; exit 64 ;;',
      "esac",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  const read = (name: string) =>
    existsSync(path(name)) ? readFileSync(path(name), "utf8") : "";
  const calls = () => read("calls").trim().split("\n");
  return {
    root,
    gog: path("gog"),
    calls,
    callsWith: (words: string) =>
      calls().filter((call) => call.includes(words)),
    environments: () => [...new Set(read("environment").trim().split("\n"))],
    handed: () => read("handed"),
    childPid: () => Number(read("child.pid")),
  };
}
