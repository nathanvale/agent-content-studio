import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { keepCheckOutput } from "./keep-checks-gog.ts";
import { testFolder } from "../test-folder.ts";

type Answer = {
  readonly fixture: string;
  readonly sleepSeconds?: number;
};

type Answers = {
  readonly status?: Answer;
  readonly clients?: Answer;
  readonly signIns?: Answer;
  readonly check?: Answer;
  readonly folder?: Answer;
};

function fixtureOutput(name: string) {
  const { exitCode, stdout, stderr } = keepCheckOutput(name);
  if (exitCode === null)
    throw new Error(`The fake gog cannot answer ${name}: it has no exit code.`);
  return { exitCode, stdout, stderr };
}

export function fakeGog(answers: Answers = {}): {
  readonly root: string;
  readonly gog: string;
  readonly calls: () => string[];
} {
  const root = testFolder("keep-checks-fake-gog-");
  const answered = (role: string, answer: Answer) => {
    const { exitCode, stdout, stderr } = fixtureOutput(answer.fixture);
    writeFileSync(join(root, `${role}.out`), stdout);
    writeFileSync(join(root, `${role}.err`), stderr);
    const pause =
      answer.sleepSeconds === undefined
        ? ""
        : `sleep ${String(answer.sleepSeconds)}; `;
    return `${pause}cat "${join(root, `${role}.out`)}"; cat "${join(root, `${role}.err`)}" >&2; exit ${String(exitCode)}`;
  };
  const gog = join(root, "gog");
  writeFileSync(
    gog,
    [
      "#!/bin/sh",
      `echo "$*" >> "${join(root, "calls")}"`,
      'case "$*" in',
      `  *"auth status"*) ${answered("status", answers.status ?? { fixture: "auth-status" })} ;;`,
      `  *"auth credentials list"*) ${answered("clients", answers.clients ?? { fixture: "auth-credentials-list" })} ;;`,
      `  *"--check"*) ${answered("check", answers.check ?? { fixture: "auth-list-check" })} ;;`,
      `  *"auth list"*) ${answered("list", answers.signIns ?? { fixture: "auth-list" })} ;;`,
      `  *"drive get"*) ${answered("folder", answers.folder ?? { fixture: "drive-get-folder" })} ;;`,
      '  *) echo "the fake gog has no answer for $*" >&2; exit 64 ;;',
      "esac",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  return {
    root,
    gog,
    calls: () => readFileSync(join(root, "calls"), "utf8").trim().split("\n"),
  };
}
