import { describe, expect, test } from "bun:test";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { recordStudioChecks } from "../scripts/record-studio-checks.ts";
import { fieldOf } from "../src/settings/rules.ts";
import { testFolder } from "./support/test-folder.ts";

const { record, scrubbed, leaksIn, sessionCheck } = recordStudioChecks;

const madeUpAccount = "Someone.Real@made-up-mail.test";
const madeUpProfile = "someone-work";
const madeUpToken = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789";
const fixtureFolder = join(import.meta.dir, "fixtures/studio-checks");
const fixtureFile = "sign-in-0.20.3.json";

const signedInStdout = [
  `Checking credentials for profile: ${madeUpProfile}...`,
  "✓ Authentication valid!",
  `  Profile: ${madeUpProfile}`,
  "  Notebooks found: 7",
  `  Account: ${madeUpAccount}`,
  "",
].join("\n");

function madeUpNlm(answer: "signed-in" | "expired") {
  const root = testFolder("record-studio-checks-");
  const fixtures = join(root, "fixtures");
  cpSync(fixtureFolder, fixtures, { recursive: true });
  const said = join(root, "said.txt");
  writeFileSync(
    said,
    answer === "signed-in"
      ? signedInStdout
      : "✗ Authentication failed: Credentials have expired.\nRun 'nlm login' to re-authenticate.\n",
  );
  const calls = join(root, "calls");
  const nlm = join(root, "nlm");
  writeFileSync(
    nlm,
    [
      "#!/bin/sh",
      `printf '%s|refresh=%s\\n' "$*" "$NOTEBOOKLM_DISABLE_HEADLESS_REFRESH" >> "${calls}"`,
      `cat "${said}"`,
      `echo "made-up warning in ${["", "Users", "someone", "cache"].join("/")} token ${madeUpToken}" >&2`,
      `exit ${answer === "signed-in" ? "0" : "2"}`,
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  const lines: string[] = [];
  return {
    fixtures,
    nlm,
    lines,
    calls: () => readFileSync(calls, "utf8").trim().split("\n"),
    host: {
      env: { PATH: process.env.PATH },
      nlm,
      fixtures,
      say: (text: string) => {
        lines.push(text);
      },
    },
  };
}

function outputsIn(fixtures: string): unknown {
  return fieldOf(
    JSON.parse(readFileSync(join(fixtures, fixtureFile), "utf8")),
    "outputs",
  );
}

describe("scripts/record-studio-checks.ts, with a made-up nlm only", () => {
  test("runs exactly nlm login --check once, with headless sign-in refresh turned off", () => {
    const place = madeUpNlm("signed-in");
    expect(record(place.host)).toBe(0);
    expect(sessionCheck).toEqual(["login", "--check"]);
    expect(place.calls()).toEqual(["login --check|refresh=1"]);
  });

  test("writes the signed-in case scrubbed and marked recorded, and keeps every hand-made case", () => {
    const place = madeUpNlm("signed-in");
    record(place.host);
    const written = readFileSync(join(place.fixtures, fixtureFile), "utf8");
    const outputs = outputsIn(place.fixtures);
    expect(fieldOf(outputs, "signed-in")).toMatchObject({
      recorded: true,
      args: ["login", "--check"],
      exitCode: 0,
      stdout:
        "Checking credentials for profile: default...\n✓ Authentication valid!\n  Profile: default\n  Notebooks found: 7\n  Account: studio@example.com\n",
      stderr: "made-up warning in /made-up/cache token made-up-id-01\n",
    });
    expect(fieldOf(fieldOf(outputs, "expired"), "handMade")).toBe(true);
    expect(
      [
        madeUpAccount,
        madeUpProfile,
        madeUpToken,
        ["", "Users", ""].join("/"),
      ].filter((value) => written.includes(value)),
    ).toEqual([]);
    expect(place.lines).toEqual([
      `Recorded signed-in into tests/fixtures/studio-checks/${fixtureFile}.\n`,
    ]);
  });

  test("an answer other than signed in writes nothing and names nlm's scrubbed answer", () => {
    const place = madeUpNlm("expired");
    const before = readFileSync(join(place.fixtures, fixtureFile), "utf8");
    expect(() => record(place.host)).toThrow(
      "did not report signed in (exit 2), so nothing was written",
    );
    expect(readFileSync(join(place.fixtures, fixtureFile), "utf8")).toBe(
      before,
    );
  });

  test("nlm missing from PATH is refused before anything runs", () => {
    const place = madeUpNlm("signed-in");
    expect(() => record({ ...place.host, nlm: null })).toThrow(
      "nlm is missing from PATH",
    );
  });

  test("a fixture folder with no readable fixture is refused after the scrub", () => {
    const place = madeUpNlm("signed-in");
    writeFileSync(join(place.fixtures, fixtureFile), "not json");
    expect(() => record(place.host)).toThrow("is not a readable JSON fixture");
  });

  test("the leak check names each kind of private value left, and passes the made-up ones", () => {
    expect(
      leaksIn(
        `${madeUpAccount} ${madeUpToken} /Users/someone/x ${madeUpProfile}`,
        [madeUpProfile.toUpperCase()],
      ),
    ).toEqual([
      "email",
      "long token",
      "private path",
      "account or profile value",
    ]);
    expect(
      leaksIn(
        JSON.stringify(
          scrubbed({
            args: ["login", "--check"],
            exitCode: 0,
            stdout: signedInStdout,
            stderr: `${madeUpToken} ${madeUpToken}`,
          }),
        ),
      ),
    ).toEqual([]);
  });
});
