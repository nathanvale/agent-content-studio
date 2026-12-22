import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setupChecksFrom } from "../src/commands/doctor-wiring.ts";
import { studioSignInChecksFor } from "../src/commands/studio-wiring.ts";
import { localChecks } from "../src/doctor/local.ts";
import { runChecks } from "../src/doctor/rules.ts";
import { FakeCheckout } from "./support/fakes/checkout.ts";
import {
  studioAccount,
  studioSignInOutput,
} from "./support/fakes/studio-checks.ts";
import type { SignInOutput } from "./support/fakes/studio-checks.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";
import { foundAt } from "./support/program-ready.ts";

setDefaultTimeout(30_000);

function stateWith(settings: string): string {
  const state = join(testFolder("doctor-studio-wiring-"), "state");
  mkdirSync(state);
  writeFileSync(join(state, "settings.json"), settings);
  return state;
}

const signedInState = () =>
  stateWith(JSON.stringify({ "studio-account": studioAccount }));

function stubNlm(answer: SignInOutput | "sleep" | "flood"): {
  readonly nlm: string;
  readonly home: string;
  readonly calls: () => string[];
} {
  const root = testFolder("doctor-studio-wiring-");
  const said = join(root, "said.txt");
  const body =
    answer === "sleep"
      ? "exec sleep 5"
      : answer === "flood"
        ? "head -c 70000 /dev/zero | tr '\\0' x; exit 0"
        : (() => {
            const output = studioSignInOutput(answer);
            writeFileSync(said, output.stdout);
            return `cat "${said}"; exit ${String(output.exitCode)}`;
          })();
  const nlm = join(root, "made-up-nlm");
  writeFileSync(
    nlm,
    [
      "#!/bin/sh",
      `printf '%s|refresh=%s|home=%s\\n' "$*" "$NOTEBOOKLM_DISABLE_HEADLESS_REFRESH" "$HOME" >> "${join(root, "calls")}"`,
      body,
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  return {
    nlm,
    home: join(root, "made-up-home"),
    calls: () =>
      existsSync(join(root, "calls"))
        ? readFileSync(join(root, "calls"), "utf8").trim().split("\n")
        : [],
  };
}

test("studio.signed-in runs exactly nlm login --check through the kernel's programs, with headless sign-in refresh turned off and the rest of the environment kept", async () => {
  const stub = stubNlm("signed-in");
  const result = await skeleton({
    checks: setupChecksFrom(
      () => localChecks(new FakeCheckout()),
      studioSignInChecksFor(
        signedInState(),
        foundAt(stub.nlm),
        { timeoutMilliseconds: 10_000 },
        {
          HOME: stub.home,
          NOTEBOOKLM_DISABLE_HEADLESS_REFRESH: "0",
        },
      ),
    ),
  }).run(["doctor", "--verbose"]);
  expect(result, result.message).toMatchObject({
    exitCode: 0,
    data: {
      status: "pass",
      checks: [
        { id: "tools.pinned" },
        { id: "packages.locked" },
        { id: "studio.signed-in", port: "studio", status: "pass" },
      ],
    },
  });
  expect(stub.calls()).toEqual([`login --check|refresh=1|home=${stub.home}`]);
});

test("an expired sign-in through the real programs capability fails with the person repair and exits 3", async () => {
  const stub = stubNlm("expired");
  const result = await skeleton({
    checks: studioSignInChecksFor(
      signedInState(),
      foundAt(stub.nlm),
      { timeoutMilliseconds: 10_000 },
      {},
    ),
  }).run(["doctor"]);
  expect(result.exitCode, result.message).toBe(3);
  expect(result.message).toContain(
    "studio.signed-in fail: NotebookLM no longer accepts the saved sign-in of nlm's default NotebookLM profile: it expired.",
  );
});

test("a sign-in check that runs past its time limit through the real programs capability gives unknown and exit 75", async () => {
  const stub = stubNlm("sleep");
  const result = await skeleton({
    checks: studioSignInChecksFor(
      signedInState(),
      foundAt(stub.nlm),
      { timeoutMilliseconds: 200 },
      {},
    ),
  }).run(["doctor"]);
  expect(result.exitCode, result.message).toBe(75);
  expect(result.message).toContain(
    "studio.signed-in unknown: nlm login --check did not finish within its 0.2-second time limit",
  );
});

test("nlm not on PATH fails studio.signed-in with a person repair", async () => {
  const result = await skeleton({
    checks: studioSignInChecksFor(
      signedInState(),
      foundAt(null),
      { timeoutMilliseconds: 10_000 },
      {},
    ),
  }).run(["doctor"]);
  expect(result).toMatchObject({
    exitCode: 3,
    data: {
      checks: [
        {
          id: "studio.signed-in",
          status: "fail",
          repair: { applicability: "person" },
        },
      ],
    },
  });
});

test("nlm that writes more than the Studio Port reads gives unknown naming the cut output, not a time limit or being offline", async () => {
  const stub = stubNlm("flood");
  const result = await skeleton({
    checks: studioSignInChecksFor(
      signedInState(),
      foundAt(stub.nlm),
      { timeoutMilliseconds: 10_000 },
      {},
    ),
  }).run(["doctor"]);
  expect(result.exitCode, result.message).toBe(75);
  expect(result.message).toContain(
    "studio.signed-in unknown: nlm login --check gave only part of its output: it wrote more than the Studio Port reads, or another process kept that output open.",
  );
  expect(result.message).not.toContain("time limit");
  expect(result.message).not.toContain("online");
});

test("nlm whose process group the kernel could not confirm ended gives unknown naming the unconfirmed end, not a time limit or being offline", async () => {
  const checks = studioSignInChecksFor(
    signedInState(),
    foundAt("/made-up/nlm"),
    { timeoutMilliseconds: 10_000 },
    {},
  )(() =>
    Promise.resolve({
      kind: "ran",
      ...studioSignInOutput("signed-in"),
      exitCode: 0,
      terminationConfirmed: false,
      outputTruncated: false,
    }),
  );
  const report = await runChecks(checks, new AbortController().signal);
  expect(report.checks[0]).toMatchObject({
    id: "studio.signed-in",
    status: "unknown",
    cause:
      "nlm login --check left a process running after it exited, so the Studio Port cannot trust its answer.",
  });
  expect(JSON.stringify(report)).not.toContain("online");
});

const privateWord = "janedoe";

const studioExample =
  '{ "studio-account": "<the Google account that owns your Notebooks>" }';

const setupRepair = {
  applicability: "setup",
  action:
    "Run agent-content-studio setup --studio-account <the Google account that owns your Notebooks>",
} as const;

const unusableSettings = [
  {
    label: "unset",
    settings: JSON.stringify({
      "a-made-up-setting": `${privateWord}@example.com`,
    }),
    says: "is not set in the user Layer at",
    repair: () => setupRepair,
  },
  {
    label: "not one email address",
    settings: JSON.stringify({
      "studio-account": `${privateWord}@example.com ${privateWord}@example.com`,
    }),
    says: "is not a Google account: one email address",
    repair: () => setupRepair,
  },
  {
    label: "an address with a trailing comma",
    settings: JSON.stringify({
      "studio-account": `${privateWord}@example.com,`,
    }),
    says: "is not a Google account: one email address",
    repair: () => setupRepair,
  },
  {
    label: "in a user Settings file that is not JSON",
    settings: `{ "studio-account": ${privateWord}@example.com }`,
    says: "is not UTF-8 JSON",
    repair: (where: string) => ({
      applicability: "person",
      action: `Rewrite ${where} as a JSON object such as ${studioExample}, then run agent-content-studio doctor.`,
    }),
  },
] as const;

describe.each(unusableSettings)(
  "a studio-account Setting that is $label",
  ({ settings, says, repair }) => {
    const over = () => {
      const stub = stubNlm("signed-in");
      const state = stateWith(settings);
      const cli = skeleton({
        checks: studioSignInChecksFor(
          state,
          foundAt(stub.nlm),
          { timeoutMilliseconds: 10_000 },
          {},
        ),
      });
      return { cli, stub, where: join(state, "settings.json") };
    };

    test("fails studio.signed-in with a repair that works, and never starts nlm", async () => {
      const { cli, stub, where } = over();
      const containing = (text: string): unknown =>
        expect.stringContaining(text);
      const result = await cli.run(["doctor"]);
      expect(result, result.message).toMatchObject({
        exitCode: 3,
        data: {
          checks: [
            {
              id: "studio.signed-in",
              status: "fail",
              cause: containing(says),
              repair: repair(where),
            },
          ],
        },
      });
      expect(stub.calls()).toEqual([]);
    });

    test.each([
      [["doctor"]],
      [["doctor", "--json"]],
      [["setup", "--no-input"]],
      [["setup", "--no-input", "--json"]],
    ])("prints none of the file's own words from %j", async (args) => {
      const { cli } = over();
      const ran = await cli.runPlain(args);
      const printed = `${ran.stdout}${ran.stderr}`;
      expect(printed).toContain(says);
      expect(printed).not.toContain(privateWord);
    });
  },
);
