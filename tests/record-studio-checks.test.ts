import { describe, expect, test } from "bun:test";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { recordStudioChecks } from "../scripts/record-studio-checks.ts";
import { fieldOf } from "../src/pack/rules.ts";
import { studioSignInOutput } from "./support/fakes/studio-checks.ts";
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

type Answer = {
  readonly stdout: string;
  readonly exitCode: number;
  readonly sleepSeconds?: number;
};

const answers = {
  "signed-in": { stdout: signedInStdout, exitCode: 0 },
  expired: {
    stdout:
      "✗ Authentication failed: Credentials have expired.\nRun 'nlm login' to re-authenticate.\n",
    exitCode: 2,
  },
} as const satisfies Record<string, Answer>;

function madeUpNlm(given: keyof typeof answers | Answer) {
  const answer: Answer = typeof given === "string" ? answers[given] : given;
  const root = testFolder("record-studio-checks-");
  const fixtures = join(root, "fixtures");
  cpSync(fixtureFolder, fixtures, { recursive: true });
  const said = join(root, "said.txt");
  writeFileSync(said, answer.stdout);
  const calls = join(root, "calls");
  const nlm = join(root, "nlm");
  writeFileSync(
    nlm,
    [
      "#!/bin/sh",
      `printf '%s|refresh=%s\\n' "$*" "$NOTEBOOKLM_DISABLE_HEADLESS_REFRESH" >> "${calls}"`,
      ...(answer.sleepSeconds === undefined
        ? []
        : [`sleep ${String(answer.sleepSeconds)}`]),
      `cat "${said}"`,
      `echo "made-up warning in ${["", "Users", "someone", "cache"].join("/")} token ${madeUpToken}" >&2`,
      `exit ${String(answer.exitCode)}`,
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

  test("rewriting the signed-in case leaves every other case as it was, the recorded rejected session included", () => {
    const place = madeUpNlm("signed-in");
    const others = (from: unknown) =>
      Object.entries(new Object(from)).filter(([name]) => name !== "signed-in");
    const before = others(outputsIn(place.fixtures));
    record(place.host);
    const after = others(outputsIn(place.fixtures));
    expect(after).toEqual(before);
    expect(Object.fromEntries(after)).toMatchObject({
      "rejected-session": { recorded: true, exitCode: 2 },
    });
  });

  test.each([
    ["expired", "expired sign-in"],
    ["rejected-session", "expired sign-in"],
    ["redirected-session", "expired sign-in"],
    ["offline", "could not verify the sign-in"],
  ] as const)(
    "nlm's %s answer is refused with the reason: %s",
    (output, reason) => {
      const { stdout } = studioSignInOutput(output);
      const place = madeUpNlm({ stdout, exitCode: 2 });
      expect(() => record(place.host)).toThrow(
        `did not report signed in (exit 2: ${reason}), so nothing was written`,
      );
    },
  );

  test("an answer other than signed in writes nothing and names a fixed reason for it", () => {
    const place = madeUpNlm("expired");
    const before = readFileSync(join(place.fixtures, fixtureFile), "utf8");
    expect(() => record(place.host)).toThrow(
      "did not report signed in (exit 2: expired sign-in), so nothing was written",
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

  test("one token keeps one made-up id across outputs that share their ids", () => {
    const ids = new Map<string, string>();
    const output = (stdout: string) =>
      scrubbed({ args: [], exitCode: 0, stdout, stderr: "" }, ids).stdout;
    const other = `${madeUpToken}x`;
    expect(output(`${other} ${madeUpToken}`)).toBe(
      "made-up-id-01 made-up-id-02",
    );
    expect(output(madeUpToken)).toBe("made-up-id-02");
  });

  test("the recorded nlm outputs this repository keeps hold no address but the made-up one, no long token and no private path", () => {
    const recorded = Object.entries(
      new Object(outputsIn(fixtureFolder)),
    ).filter(([, output]) => fieldOf(output, "recorded") === true);
    expect(
      recorded.map(([name, output]) => [
        name,
        leaksIn(
          JSON.stringify([
            fieldOf(output, "stdout"),
            fieldOf(output, "stderr"),
          ]),
        ),
      ]),
    ).toEqual([
      ["signed-in", []],
      ["rejected-session", []],
    ]);
  });

  test("a profile nlm cannot find is refused with a fixed reason and the exit code, never the profile name nlm printed", () => {
    const place = madeUpNlm({
      stdout: `✗ Authentication failed: Profile not found: ${madeUpProfile}\nRun 'nlm login' to create a profile.\n`,
      exitCode: 2,
    });
    let message = "";
    try {
      record(place.host);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain(
      "nlm login --check did not report signed in (exit 2: no NotebookLM profile), so nothing was written",
    );
    expect(message).not.toContain(madeUpProfile);
  });

  test("an nlm that runs past the recorder's time limit is refused as a timeout, not as a sign-in to do", () => {
    const place = madeUpNlm({
      stdout: signedInStdout,
      exitCode: 0,
      sleepSeconds: 5,
    });
    expect(() => record({ ...place.host, limitMilliseconds: 300 })).toThrow(
      "nlm login --check did not finish within the recorder's 0.3-second time limit, so nothing was written",
    );
  });

  test("the signed-in text with exit 1 is not signed in, so nothing is written", () => {
    const place = madeUpNlm({ stdout: signedInStdout, exitCode: 1 });
    const before = readFileSync(join(place.fixtures, fixtureFile), "utf8");
    expect(() => record(place.host)).toThrow(
      "did not report signed in (exit 1: no sign-in answer)",
    );
    expect(readFileSync(join(place.fixtures, fixtureFile), "utf8")).toBe(
      before,
    );
  });

  test("a profile name left on a line the scrub does not match is refused as a leak, and the fixture is unchanged", () => {
    const place = madeUpNlm({
      stdout: `${signedInStdout}  Using the saved cookies of ${madeUpProfile}\n`,
      exitCode: 0,
    });
    const before = readFileSync(join(place.fixtures, fixtureFile), "utf8");
    expect(() => record(place.host)).toThrow(
      "The scrubbed output still holds 1 private value(s) (account or profile value), so nothing was written",
    );
    expect(readFileSync(join(place.fixtures, fixtureFile), "utf8")).toBe(
      before,
    );
  });
});
