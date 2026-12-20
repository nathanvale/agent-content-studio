import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fieldOf } from "../src/settings/rules.ts";
import { studioSignInOutput } from "./support/fakes/studio-checks.ts";
import { testFolder } from "./support/test-folder.ts";

setDefaultTimeout(60_000);

const cli = join(import.meta.dir, "../src/cli.ts");

test("through src/cli.ts, doctor runs studio.signed-in through a made-up nlm on PATH and shows publish.ready as not set up", async () => {
  const root = testFolder("doctor-studio-cli-");
  const said = join(root, "said.txt");
  writeFileSync(said, studioSignInOutput("signed-in").stdout);
  writeFileSync(
    join(root, "nlm"),
    [
      "#!/bin/sh",
      `printf '%s|refresh=%s\\n' "$*" "$NOTEBOOKLM_DISABLE_HEADLESS_REFRESH" >> "${join(root, "calls")}"`,
      `cat "${said}"`,
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  const child = Bun.spawn([process.execPath, cli, "doctor", "--json"], {
    cwd: root,
    env: {
      PATH: `${root}:/usr/bin:/bin`,
      HOME: root,
      XDG_STATE_HOME: join(root, "state"),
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
  expect(readFileSync(join(root, "calls"), "utf8")).toBe(
    "login --check|refresh=1\n",
  );
});
