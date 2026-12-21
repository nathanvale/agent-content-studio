import { expect, setDefaultTimeout, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fieldOf } from "../src/settings/rules.ts";
import { testFolder } from "./support/test-folder.ts";

setDefaultTimeout(30_000);

const repository = resolve(import.meta.dir, "..");
const miseFile = join(repository, ".config", "mise.toml");
const rerun = "then run bun test tests/mise-run-setup.test.ts";
const runMilliseconds = 20_000;

function setupEntry(): unknown {
  const config: unknown = Bun.TOML.parse(readFileSync(miseFile, "utf8"));
  return fieldOf(fieldOf(config, "tasks"), "setup");
}

function setupScript(): string {
  const script = fieldOf(setupEntry(), "run");
  if (typeof script !== "string")
    throw new Error(
      `${miseFile} gives [tasks.setup] no run string (got ${JSON.stringify(script)}). Repair: write the setup script there as one string, ${rerun}.`,
    );
  return script.trimStart();
}

function realMise(): string {
  const path = Bun.which("mise");
  if (path === null)
    throw new Error(
      `mise is not on PATH, so this test cannot run the setup task the way a person does. Repair: install mise (hosted runs get it from the jdx/mise-action step in .github/workflows/ci.yml), ${rerun}.`,
    );
  return path;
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

function standInFolder({
  exits = {},
  miseIn = "bin",
}: {
  exits?: Exits;
  miseIn?: string;
}) {
  const root = testFolder("mise-run-setup-");
  const calls = join(root, "calls");
  writeFileSync(calls, "");
  program(
    join(root, "downloads"),
    "bun",
    `${record("bun")}
pwd > "$HOME/bun-ran-in"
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
  return {
    root,
    env: {
      HOME: root,
      PATH: `${join(root, "bin")}:/usr/bin:/bin`,
      CALLS: calls,
      DOWNLOADS: join(root, "downloads"),
      INSTALLED: join(root, "installed"),
    },
  };
}

function run(
  command: readonly string[],
  cwd: string,
  env: Record<string, string>,
) {
  const ran = Bun.spawnSync([...command], {
    cwd,
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    timeout: runMilliseconds,
    killSignal: "SIGKILL",
  });
  const stderr = ran.stderr.toString();
  if (ran.exitedDueToTimeout)
    throw new Error(
      `${command.join(" ")} did not end within ${String(runMilliseconds)} ms. Repair: check which step waits, ${rerun}.\n${stderr}`,
    );
  return { exitCode: ran.exitCode, stdout: ran.stdout.toString(), stderr };
}

function callsIn(root: string): string[][] {
  return readFileSync(join(root, "calls"), "utf8")
    .split("\u001E")
    .slice(0, -1)
    .map((call) => call.split("\u001F"));
}

function runSetupEntry(
  args: readonly string[],
  options: { exits?: Exits; miseIn?: string } = {},
) {
  const { root, env } = standInFolder(options);
  const script = join(root, "entry");
  writeFileSync(script, setupScript(), { mode: 0o755 });
  return { ...run([script, ...args], root, env), calls: callsIn(root) };
}

function freshClone(addedToml = "") {
  const mise = realMise();
  const { root, env } = standInFolder({ exits: { setup: 75 } });
  const checkout = join(root, "checkout");
  const subfolder = join(checkout, "docs", "deep");
  mkdirSync(subfolder, { recursive: true });
  mkdirSync(join(checkout, ".config"));
  copyFileSync(join(repository, "mise.toml"), join(checkout, "mise.toml"));
  writeFileSync(
    join(checkout, ".config", "mise.toml"),
    `${readFileSync(miseFile, "utf8")}${addedToml}`,
  );
  const isolated = {
    ...env,
    MISE_DATA_DIR: join(root, "mise-data"),
    MISE_CONFIG_DIR: join(root, "mise-config"),
    MISE_SYSTEM_CONFIG_DIR: join(root, "mise-system"),
    MISE_STATE_DIR: join(root, "mise-state"),
    MISE_CACHE_DIR: join(root, "mise-cache"),
    MISE_AUTO_INSTALL: "false",
    MISE_OFFLINE: "true",
  };
  return {
    root,
    checkout,
    mise: (...args: readonly string[]) =>
      run([mise, ...args], subfolder, isolated),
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
  const { exitCode, calls, stderr } = runSetupEntry(args);
  expect({ exitCode, calls: calls.slice(-2) }, stderr).toEqual({
    exitCode: 0,
    calls: setupStep(...args),
  });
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
  const { exitCode, stdout, stderr } = runSetupEntry([]);
  expect({ exitCode, stdout, stderr }).toEqual({
    exitCode: 0,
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

test("the setup task asks mise for the terminal, so Setup can prompt", () => {
  expect(fieldOf(setupEntry(), "interactive")).toBe(true);
});

test("the start script the setup task runs is the command-line tool in src/cli.ts", () => {
  const manifest: unknown = JSON.parse(
    readFileSync(join(repository, "package.json"), "utf8"),
  );
  expect(fieldOf(fieldOf(manifest, "scripts"), "start")).toBe(
    "bun --no-env-file run src/cli.ts",
  );
});

test("from a subfolder, the real mise runs the task in the checkout, hands --help and the other arguments to Setup and returns Setup's exit code 75", () => {
  const clone = freshClone();
  const args = ["plan", "--help", "--no-input", "a made-up  account", ""];
  const { exitCode, stdout, stderr } = clone.mise("run", "setup", ...args);
  expect(
    {
      exitCode,
      stdout,
      calls: callsIn(clone.root),
      ranIn: readFileSync(join(clone.root, "bun-ran-in"), "utf8"),
      downloaded: existsSync(join(clone.root, "mise-data", "installs")),
    },
    stderr,
  ).toEqual({
    exitCode: 75,
    stdout: "bun run output\n",
    calls: [...toolsStep, ...packagesStep, ...setupStep(...args)],
    ranIn: `${clone.checkout}\n`,
    downloaded: false,
  });
});

test("the real mise lists the setup task in a clone nobody has trusted", () => {
  const { exitCode, stdout, stderr } = freshClone().mise(
    "tasks",
    "ls",
    "--name-only",
  );
  expect({ exitCode, stdout }, stderr).toEqual({
    exitCode: 0,
    stdout: "setup\n",
  });
});

test("the same clone with an env table is refused until mise trust, so the listing above would show a trust need", () => {
  const { exitCode, stderr } = freshClone('\n[env]\nMADE_UP = "yes"\n').mise(
    "tasks",
    "ls",
    "--name-only",
  );
  expect(exitCode, stderr).toBe(1);
  expect(stderr).toContain("are not trusted");
});
