import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isRecord } from "../scripts/toolchain-workflows.ts";
import { testFolder } from "./support/test-folder.ts";

setDefaultTimeout(30_000);

const miseFile = resolve(import.meta.dir, "..", ".config", "mise.toml");
const runMilliseconds = 20_000;

function setupEntry(): Record<string, unknown> {
  const config: unknown = Bun.TOML.parse(readFileSync(miseFile, "utf8"));
  const tasks = isRecord(config) ? config.tasks : undefined;
  const entry = isRecord(tasks) ? tasks.setup : undefined;
  if (!isRecord(entry))
    throw new Error(
      `${miseFile} declares no [tasks.setup] table. Repair: declare the setup task there, then run bun test tests/mise-run-setup.test.ts.`,
    );
  return entry;
}

function program(folder: string, name: string, body: string): string {
  mkdirSync(folder, { recursive: true });
  const path = join(folder, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return path;
}

const record = (name: string) =>
  `{ printf '${name}'; for each in "$@"; do printf '\\037%s' "$each"; done; printf '\\036'; } >> "$CALLS"`;

type Exits = {
  readonly tools?: number;
  readonly packages?: number;
  readonly setup?: number;
};

function runSetupEntry(
  args: readonly string[],
  { exits = {}, miseIn = "bin" }: { exits?: Exits; miseIn?: string } = {},
) {
  const root = testFolder("mise-run-setup-");
  const calls = join(root, "calls");
  writeFileSync(calls, "");
  const installed = join(root, "installed");
  program(
    join(root, "downloads"),
    "bun",
    `${record("bun")}
echo "bun $1 output"
case "$1" in
  install) exit ${String(exits.packages ?? 0)} ;;
  *) exit ${String(exits.setup ?? 0)} ;;
esac`,
  );
  program(
    join(root, miseIn),
    "mise",
    `${record("mise")}
case "$1" in
  install)
    echo "mise install output"
    [ ${String(exits.tools ?? 0)} = 0 ] || exit ${String(exits.tools ?? 0)}
    mv "$DOWNLOADS" "$INSTALLED"
    ;;
  exec)
    shift 2
    PATH="$INSTALLED:$PATH" exec "$@"
    ;;
esac`,
  );
  const body = join(root, "entry");
  writeFileSync(body, String(setupEntry().run).trimStart(), { mode: 0o755 });
  const ran = Bun.spawnSync([body, ...args], {
    cwd: root,
    env: {
      HOME: root,
      PATH: `${join(root, "bin")}:/usr/bin:/bin`,
      CALLS: calls,
      DOWNLOADS: join(root, "downloads"),
      INSTALLED: installed,
    },
    stdout: "pipe",
    stderr: "pipe",
    timeout: runMilliseconds,
    killSignal: "SIGKILL",
  });
  if (ran.exitedDueToTimeout)
    throw new Error(
      `The setup task did not end within ${String(runMilliseconds)} ms. Repair: check which step waits, then run bun test tests/mise-run-setup.test.ts.`,
    );
  return {
    exitCode: ran.exitCode,
    stdout: ran.stdout.toString(),
    stderr: ran.stderr.toString(),
    calls: readFileSync(calls, "utf8")
      .split("\u001E")
      .slice(0, -1)
      .map((call) => call.split("\u001F")),
  };
}

const toolsStep = [["mise", "install"]];
const packagesStep = [
  ["mise", "exec", "--", "bun", "install", "--frozen-lockfile"],
  ["bun", "install", "--frozen-lockfile"],
];
const setupStep = (...args: readonly string[]) => [
  ["mise", "exec", "--", "bun", "run", "--silent", "start", "setup", ...args],
  ["bun", "run", "--silent", "start", "setup", ...args],
];

test("with bun off PATH until mise installs it, the setup task installs the tools, then the packages, then starts Setup", () => {
  const { exitCode, calls, stderr } = runSetupEntry([]);
  expect({ exitCode, calls }, stderr).toEqual({
    exitCode: 0,
    calls: [...toolsStep, ...packagesStep, ...setupStep()],
  });
});

test("every argument reaches Setup unchanged, with its spaces, quotes, dollar signs and empty values", () => {
  const args = [
    "plan",
    "--no-input",
    "--studio-account",
    "a made-up  account",
    "",
    "$HOME",
    `it's "quoted"`,
    "*",
    "--",
    "--help",
  ];
  expect(runSetupEntry(args).calls.slice(-2)).toEqual(setupStep(...args));
});

test("a failed tool install stops the task with that exit code before any package install", () => {
  const { exitCode, calls, stderr } = runSetupEntry(["plan"], {
    exits: { tools: 7 },
  });
  expect({ exitCode, calls }, stderr).toEqual({
    exitCode: 7,
    calls: toolsStep,
  });
});

test("a failed package install stops the task with that exit code before Setup", () => {
  const { exitCode, calls, stderr } = runSetupEntry(["plan"], {
    exits: { packages: 9 },
  });
  expect({ exitCode, calls }, stderr).toEqual({
    exitCode: 9,
    calls: [...toolsStep, ...packagesStep],
  });
});

test.each([3, 75])("Setup's exit code %i reaches the caller", (setup) => {
  const { exitCode, stderr } = runSetupEntry([], { exits: { setup } });
  expect(exitCode, stderr).toBe(setup);
});

test("only Setup writes to stdout; the install steps write to stderr", () => {
  const { stdout, stderr } = runSetupEntry([]);
  expect({ stdout, stderr }).toEqual({
    stdout: "bun run output\n",
    stderr: "mise install output\nbun install output\n",
  });
});

test("mise is found where its installer puts it when that folder is not on PATH", () => {
  const { exitCode, calls, stderr } = runSetupEntry([], {
    miseIn: ".local/bin",
  });
  expect({ exitCode, calls }, stderr).toEqual({
    exitCode: 0,
    calls: [...toolsStep, ...packagesStep, ...setupStep()],
  });
});

test("mise hands --help to Setup and gives Setup the terminal", () => {
  expect(setupEntry()).toMatchObject({ raw_args: true, interactive: true });
});
