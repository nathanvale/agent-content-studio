import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { testFolder } from "./support/test-folder.ts";

const cli = join(import.meta.dir, "../src/cli.ts");

setDefaultTimeout(30_000);

function invoke(home: string, ...argv: string[]) {
  const ran = Bun.spawnSync([process.execPath, cli, ...argv], {
    cwd: home,
    env: { ...process.env, XDG_STATE_HOME: join(home, "state"), NO_COLOR: "1" },
    stdout: "pipe",
    stderr: "pipe",
    timeout: 20_000,
  });
  return {
    exitCode: ran.exitCode,
    stdout: ran.stdout.toString(),
    stderr: ran.stderr.toString(),
  };
}

test("the released CLI, which ships no Studio Adapter yet, refuses each changing command by naming the missing Adapter and its repair, and still plans", () => {
  const home = testFolder("cli-adapters-");
  try {
    writeFileSync(join(home, "note.md"), "# A made-up note\n");
    expect([
      invoke(home, "artifact", "make", "--source", "note.md"),
      invoke(home, "artifact", "promote", "art-run-none"),
      invoke(home, "episode", "publish", "art-run-none", "--feed", "test"),
    ]).toEqual([
      {
        exitCode: 3,
        stdout: "",
        stderr:
          "agent-content-studio: The Studio Port has no Adapter in this release: the notebooklm module arrives in a later release. [DOMAIN_ADAPTER_MISSING]\nRepair: Use a release that ships the Adapter the message names; plans and state report work without it.\n",
      },
      {
        exitCode: 3,
        stdout: "",
        stderr:
          "agent-content-studio: No Artifact art-run-none is in user state. [DOMAIN_ARTIFACT_UNKNOWN]\nRepair: Run state report to list Artifact keys, then run this command with one of them.\n",
      },
      {
        exitCode: 3,
        stdout: "",
        stderr:
          "agent-content-studio: No Artifact art-run-none is in user state. [DOMAIN_ARTIFACT_UNKNOWN]\nRepair: Run state report to list Artifact keys, then run this command with one of them.\n",
      },
    ]);
    const plan = invoke(
      home,
      "artifact",
      "make",
      "plan",
      "--source",
      "note.md",
    );
    expect({ exitCode: plan.exitCode, stderr: plan.stderr }).toEqual({
      exitCode: 0,
      stderr: "",
    });
    expect(plan.stdout).toContain('"layer": "declared-default"');
    const report = invoke(home, "state", "report");
    expect({
      exitCode: report.exitCode,
      stderr: report.stderr,
      first: report.stdout.split("\n")[0],
    }).toEqual({
      exitCode: 0,
      stderr: "",
      first: "0 unfinished changes, 0 Artifacts, 0 Episodes.",
    });
    expect(readdirSync(join(home))).toEqual(["note.md"]);
  } finally {
    rmSync(home, { recursive: true });
  }
});

test("--feed has no default, so publish without it is a usage refusal", () => {
  const home = testFolder("cli-adapters-");
  try {
    const ran = invoke(home, "episode", "publish", "art-run-none");
    expect(ran.exitCode, `${ran.stderr}${ran.stdout}`).toBe(2);
    expect(ran.stderr).toContain("--feed");
  } finally {
    rmSync(home, { recursive: true });
  }
});

test("the released CLI, which ships no infographic Studio Adapter yet, says so on infographic make plan", () => {
  const home = testFolder("cli-adapters-");
  try {
    writeFileSync(join(home, "note.md"), "# A made-up note\n");
    expect(
      invoke(
        home,
        "infographic",
        "make",
        "plan",
        "--source",
        "note.md",
        "--key-message",
        "Crabs hide.",
      ),
    ).toEqual({
      exitCode: 3,
      stdout: "",
      stderr:
        "agent-content-studio: The infographic Studio Port has no Adapter in this release: the infographic module arrives in a later release. [DOMAIN_ADAPTER_MISSING]\nRepair: Use a release that ships the Adapter the message names.\n",
    });
    expect(readdirSync(home)).toEqual(["note.md"]);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
