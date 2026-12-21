import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fieldOf } from "../src/settings/rules.ts";
import { keepAccount, keepFolder } from "./support/fakes/keep-checks-gog.ts";
import { fakeGog } from "./support/fakes/keep-checks-fake-gog.ts";

setDefaultTimeout(90_000);

const cli = join(import.meta.dir, "../src/cli.ts");

async function doctorThroughCli(answers: Parameters<typeof fakeGog>[0]) {
  const fake = fakeGog(answers);
  const state = join(fake.root, "state");
  mkdirSync(join(state, "agent-content-studio"), { recursive: true });
  writeFileSync(
    join(state, "agent-content-studio", "settings.json"),
    JSON.stringify({ "keep-account": keepAccount, "keep-folder": keepFolder }),
  );
  writeFileSync(join(fake.root, "mise"), "#!/bin/sh\necho '{}'\n", {
    mode: 0o755,
  });
  const child = Bun.spawn([process.execPath, cli, "doctor", "--json"], {
    cwd: fake.root,
    env: {
      PATH: `${fake.root}:/usr/bin:/bin`,
      HOME: fake.root,
      XDG_STATE_HOME: state,
      NO_COLOR: "1",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  const envelope: unknown = JSON.parse(stdout);
  const checks = fieldOf(
    fieldOf(fieldOf(envelope, "result"), "data"),
    "checks",
  );
  const keep = (Array.isArray(checks) ? checks : []).filter((entry) =>
    String(fieldOf(entry, "id")).startsWith("keep."),
  );
  return { exitCode, stderr, keep };
}

test("through src/cli.ts, each network check's default time limit is 10 seconds", async () => {
  const ran = await doctorThroughCli({
    check: { fixture: "auth-list-check", sleepSeconds: 15 },
  });
  expect(ran, ran.stderr).toMatchObject({
    exitCode: 3,
    keep: [
      { id: "keep.client.present", status: "pass" },
      {
        id: "keep.account.signed-in",
        status: "unknown",
        cause:
          "gog auth list --check did not finish within its 10-second time limit, or wrote more output than the Keep Port reads.",
      },
      { id: "keep.folder.ready", status: "unknown" },
    ],
  });
});

test("through src/cli.ts, the whole Doctor run is capped at 20 seconds", async () => {
  const ran = await doctorThroughCli({
    status: { fixture: "auth-status", sleepSeconds: 8 },
    signIns: { fixture: "auth-list", sleepSeconds: 8 },
    check: { fixture: "auth-list-check", sleepSeconds: 15 },
  });
  expect(ran, ran.stderr).toMatchObject({
    exitCode: 3,
    keep: [
      { id: "keep.client.present", status: "pass" },
      {
        id: "keep.account.signed-in",
        status: "unknown",
        cause:
          "keep.account.signed-in did not finish within Doctor's 20-second run cap",
      },
      { id: "keep.folder.ready", status: "unknown" },
    ],
  });
});
