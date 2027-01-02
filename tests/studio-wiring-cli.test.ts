import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RunKey } from "../src/artifact/rules.ts";
import { Catalogue } from "../src/catalogue/catalogue.ts";
import { fieldOf } from "../src/pack/rules.ts";
import {
  studioAccount,
  studioSignInOutput,
} from "./support/fakes/studio-checks.ts";
import { keyMessage, noteText } from "./support/infographic.ts";
import { stringListIn } from "./support/meme.ts";
import { miseWhichFindsNone } from "./support/program-ready.ts";
import { testFolder } from "./support/test-folder.ts";

setDefaultTimeout(60_000);

const cli = join(import.meta.dir, "../src/cli.ts");

function wiredCli() {
  const root = testFolder("studio-wiring-cli-");
  const stateRoot = join(root, "state", "agent-content-studio");
  const bin = join(root, "bin");
  const pinned = join(root, "pinned");
  for (const folder of [stateRoot, bin, pinned])
    mkdirSync(folder, { recursive: true, mode: 0o700 });
  const script = (folder: string, tool: string, lines: readonly string[]) => {
    const path = join(folder, tool);
    writeFileSync(path, ["#!/bin/sh", ...lines, ""].join("\n"), {
      mode: 0o755,
    });
    return path;
  };
  const said = join(root, "said.txt");
  writeFileSync(said, studioSignInOutput("signed-in").stdout);
  const calls = (name: string) => join(root, `${name}-calls`);
  const nlm = (name: string, version: string) => [
    `printf '%s\\n' "$*" >> "${calls(name)}"`,
    `if [ "$1" = --version ]; then echo "nlm version ${version}"; exit 0; fi`,
    `cat "${said}"`,
  ];
  script(bin, "nlm", nlm("older", "0.15.8"));
  const pinnedNlm = script(pinned, "nlm", nlm("pinned", "0.20.3"));
  const credentials = script(bin, "credentials", ["exit 1"]);
  script(bin, "mise", [
    `if [ "$*" = "which nlm" ]; then echo "${pinnedNlm}"; exit 0; fi`,
    miseWhichFindsNone,
    "echo '{}'",
  ]);
  writeFileSync(
    join(stateRoot, "settings.json"),
    JSON.stringify({
      "studio-account": studioAccount,
      "picture-program": "/a/system/folder/picture-program",
    }),
  );
  writeFileSync(join(root, "tides.md"), noteText);
  return {
    stateRoot,
    credentials,
    callsOf: (name: "older" | "pinned") =>
      existsSync(calls(name)) ? readFileSync(calls(name), "utf8") : "",
    run: (...args: readonly string[]) => {
      const ran = Bun.spawnSync([process.execPath, cli, ...args, "--json"], {
        cwd: root,
        env: {
          PATH: `${bin}:/usr/bin:/bin`,
          HOME: root,
          XDG_STATE_HOME: join(root, "state"),
          NO_COLOR: "1",
        },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      const envelope: unknown = JSON.parse(ran.stdout.toString());
      return fieldOf(envelope, "result");
    },
  };
}

test("through src/cli.ts, Doctor finds the credentials program and runs only the pinned nlm", () => {
  const wired = wiredCli();
  const checks = fieldOf(fieldOf(wired.run("doctor"), "data"), "checks");
  const rows: readonly unknown[] = Array.isArray(checks) ? checks : [];
  const found = rows.find(
    (entry) => fieldOf(entry, "id") === "credentials.found",
  );
  expect(fieldOf(found, "status")).toBe("pass");
  expect(fieldOf(found, "cause")).toContain(wired.credentials);
  expect(wired.callsOf("pinned")).toContain("login --check");
  expect(wired.callsOf("older")).toBe("");
});

test("through src/cli.ts, making an infographic runs only the pinned nlm", () => {
  const wired = wiredCli();
  const planned = wired.run(
    "infographic",
    "make",
    "plan",
    "--source",
    "tides.md",
    "--key-message",
    keyMessage,
  );
  wired.run(...stringListIn(fieldOf(planned, "data"), "yesCommand"));
  expect(wired.callsOf("pinned")).toContain("--version");
  expect(wired.callsOf("pinned")).toContain("login --check");
  expect(wired.callsOf("older")).toBe("");
});

test("through src/cli.ts, a handed-in try can be looked at while OpenAI is on", async () => {
  const wired = wiredCli();
  const run = RunKey.parse("run-handed-in");
  if (!run.ok) throw new Error(run.cause);
  await new Catalogue(join(wired.stateRoot, "catalogue")).writeRun({
    kind: "active",
    run: run.value,
    requestSha256: "b".repeat(64),
    askedBy: "sam",
    imageStudio: {
      kind: "hand-in",
      madeWith: "made-up tool",
      digitalSourceType: "trainedAlgorithmicMedia",
    },
  });
  expect(fieldOf(wired.run("meme", "look", run.value.text), "causeCode")).toBe(
    "SUCCESS_UNCHANGED",
  );
});
