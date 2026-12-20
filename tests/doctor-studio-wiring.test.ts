import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setupChecksFrom } from "../src/commands/doctor-wiring.ts";
import { studioSignInChecksFor } from "../src/commands/studio-wiring.ts";
import { localChecks } from "../src/doctor/local.ts";
import { runChecks } from "../src/doctor/rules.ts";
import { FakeCheckout } from "./support/fakes/checkout.ts";
import { studioSignInOutput } from "./support/fakes/studio-checks.ts";
import type { SignInOutput } from "./support/fakes/studio-checks.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

setDefaultTimeout(30_000);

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
    calls: () => readFileSync(join(root, "calls"), "utf8").trim().split("\n"),
  };
}

test("studio.signed-in runs exactly nlm login --check through the kernel's programs, with headless sign-in refresh turned off and the rest of the environment kept", async () => {
  const stub = stubNlm("signed-in");
  const result = await skeleton({
    checks: setupChecksFrom(
      () => localChecks(new FakeCheckout()),
      studioSignInChecksFor(
        stub.nlm,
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
      stub.nlm,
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
    checks: studioSignInChecksFor(stub.nlm, { timeoutMilliseconds: 200 }, {}),
  }).run(["doctor"]);
  expect(result.exitCode, result.message).toBe(75);
  expect(result.message).toContain(
    "studio.signed-in unknown: nlm login --check did not finish within its 0.2-second time limit",
  );
});

test("nlm not on PATH fails studio.signed-in with a person repair", async () => {
  const result = await skeleton({
    checks: studioSignInChecksFor(null, { timeoutMilliseconds: 10_000 }, {}),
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
      stub.nlm,
      { timeoutMilliseconds: 10_000 },
      {},
    ),
  }).run(["doctor"]);
  expect(result.exitCode, result.message).toBe(75);
  expect(result.message).toContain(
    "studio.signed-in unknown: nlm login --check wrote more output than the Studio Port reads, so its answer is cut short.",
  );
  expect(result.message).not.toContain("time limit");
  expect(result.message).not.toContain("online");
});

test("nlm whose process group the kernel could not confirm ended gives unknown naming the unconfirmed end, not a time limit or being offline", async () => {
  const checks = studioSignInChecksFor(
    "/made-up/nlm",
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
