import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fieldOf } from "../src/pack/rules.ts";
import {
  otherAccount,
  studioAccount,
  studioSignInOutput,
} from "./support/fakes/studio-checks.ts";
import { miseWhichFindsNone } from "./support/program-ready.ts";
import { testFolder } from "./support/test-folder.ts";

setDefaultTimeout(60_000);

const cli = join(import.meta.dir, "../src/cli.ts");

async function throughCli(
  args: readonly string[],
  settings: Record<string, string>,
) {
  const root = testFolder("doctor-studio-cli-");
  const state = join(root, "state");
  mkdirSync(join(state, "agent-content-studio"), { recursive: true });
  writeFileSync(
    join(state, "agent-content-studio", "settings.json"),
    JSON.stringify(settings),
  );
  const said = join(root, "said.txt");
  writeFileSync(said, studioSignInOutput("signed-in").stdout);
  writeFileSync(
    join(root, "nlm"),
    [
      "#!/bin/sh",
      `printf '%s|refresh=%s\\n' "$*" "$NOTEBOOKLM_DISABLE_HEADLESS_REFRESH" >> "${join(root, "calls")}"`,
      'if [ "$1" = "--version" ]; then echo "nlm version 0.20.3"; exit 0; fi',
      `cat "${said}"`,
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  writeFileSync(
    join(root, "mise"),
    `#!/bin/sh\n${miseWhichFindsNone}\necho '{}'\n`,
    { mode: 0o755 },
  );
  const child = Bun.spawn([process.execPath, cli, ...args], {
    cwd: root,
    env: {
      PATH: `${root}:/usr/bin:/bin`,
      HOME: root,
      XDG_STATE_HOME: state,
      NO_COLOR: "1",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  const calls = join(root, "calls");
  return {
    stdout,
    stderr,
    calls: existsSync(calls) ? readFileSync(calls, "utf8") : "",
  };
}

test("through src/cli.ts, doctor runs studio.signed-in through a made-up nlm on PATH and shows publish.ready as not set up", async () => {
  const { stdout, stderr, calls } = await throughCli(["doctor", "--json"], {
    "studio-account": studioAccount,
  });
  const checks = fieldOf(
    fieldOf(fieldOf(JSON.parse(stdout), "result"), "data"),
    "checks",
  );
  const rows = (Array.isArray(checks) ? checks : [])
    .filter((entry) =>
      ["studio.signed-in", "publish.ready"].includes(
        String(fieldOf(entry, "id")),
      ),
    )
    .map((entry) => ({
      id: fieldOf(entry, "id"),
      port: fieldOf(entry, "port"),
      status: fieldOf(entry, "status"),
      applicability: fieldOf(fieldOf(entry, "repair"), "applicability"),
    }));
  expect(rows, stderr).toEqual([
    {
      id: "studio.signed-in",
      port: "studio",
      status: "pass",
      applicability: undefined,
    },
    {
      id: "publish.ready",
      port: "publish",
      status: "not set up",
      applicability: "none",
    },
  ]);
  expect(calls.trim().split("\n").toSorted()).toEqual([
    "--version|refresh=1",
    "login --check|refresh=1",
  ]);
});

describe("through src/cli.ts, with nlm signed in as another account than the studio-account Setting's", () => {
  test.each([
    { args: ["doctor"], says: "a different account" },
    { args: ["doctor", "--verbose"], says: "a different account" },
    { args: ["doctor", "--json"], says: "a different account" },
    {
      args: ["setup", "plan"],
      says: "Sign nlm in as the studio-account Setting's account",
    },
    {
      args: ["setup", "plan", "--json"],
      says: "Sign nlm in as the studio-account Setting's account",
    },
  ])("$args says so and prints no address", async ({ args, says }) => {
    const ran = await throughCli(args, { "studio-account": otherAccount });
    const printed = `${ran.stdout}${ran.stderr}`;
    expect(printed).toContain(says);
    expect(printed).not.toContain("@");
    expect(ran.calls.trim().split("\n").toSorted()).toEqual([
      "--version|refresh=1",
      "login --check|refresh=1",
    ]);
  });
});
