import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setupChecksFrom } from "../src/commands/doctor-wiring.ts";
import { driveKeepChecksFor } from "../src/commands/keep-wiring.ts";
import { localChecks } from "../src/doctor/local.ts";
import { FakeCheckout } from "./support/fakes/checkout.ts";
import { keepAccount, keepFolder } from "./support/fakes/keep-checks-gog.ts";
import { skeleton } from "./support/skeleton.ts";
import { fakeGog } from "./support/fakes/keep-checks-fake-gog.ts";
import { foundAt } from "./support/program-ready.ts";

setDefaultTimeout(30_000);

const now = () => Date.parse("2026-12-20T09:00:00Z");

function fakeGogIn(answers: Parameters<typeof fakeGog>[0] = {}) {
  const fake = fakeGog(answers);
  return { ...fake, state: join(fake.root, "state") };
}

function settingsIn(state: string, settings: Record<string, string>): void {
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, "settings.json"), JSON.stringify(settings));
}

const bothSettings = { "keep-account": keepAccount, "keep-folder": keepFolder };

test("the drive Keep Adapter's checks, with their default time limit and clock, run gog through the kernel's programs after the checkout's checks, and a ready Keep exits 0", async () => {
  const fake = fakeGogIn();
  settingsIn(fake.state, bothSettings);
  const result = await skeleton({
    checks: setupChecksFrom(
      () => localChecks(new FakeCheckout()),
      driveKeepChecksFor(fake.state, foundAt(fake.gog)),
    ),
  }).run(["doctor", "--verbose"]);
  expect(result, result.message).toMatchObject({
    exitCode: 0,
    data: {
      status: "pass",
      checks: [
        { id: "tools.pinned" },
        { id: "packages.locked" },
        { id: "keep.client.present", status: "pass" },
        { id: "keep.account.signed-in", status: "pass" },
        { id: "keep.folder.ready", status: "pass" },
      ],
    },
  });
  expect(fake.calls().filter((call) => !call.includes("--no-input"))).toEqual(
    [],
  );
});

test("a sign-in check that runs past its time limit through the real programs capability gives unknown and exit 75", async () => {
  const fake = fakeGogIn({
    check: { fixture: "auth-list-check", sleepSeconds: 5 },
  });
  settingsIn(fake.state, bothSettings);
  const result = await skeleton({
    checks: driveKeepChecksFor(fake.state, foundAt(fake.gog), {
      timeoutMilliseconds: 200,
      now,
    }),
  }).run(["doctor"]);
  expect(result.exitCode, result.message).toBe(75);
  expect(result.message).toContain(
    "keep.account.signed-in unknown: gog auth list --check did not finish within its 0.2-second time limit",
  );
  expect(result.message).toContain(
    "keep.folder.ready unknown: waiting on: keep.account.signed-in",
  );
});

test("unset keep Settings fail their checks with setup repairs, and gog not on PATH fails keep.client.present", async () => {
  const fake = fakeGogIn();
  settingsIn(fake.state, {});
  const unset = await skeleton({
    checks: driveKeepChecksFor(fake.state, foundAt(fake.gog), {
      timeoutMilliseconds: 10_000,
      now,
    }),
  }).run(["doctor"]);
  expect(unset).toMatchObject({
    exitCode: 3,
    data: {
      checks: [
        { id: "keep.client.present", status: "pass" },
        {
          id: "keep.account.signed-in",
          status: "fail",
          repair: { applicability: "setup" },
        },
        { id: "keep.folder.ready", status: "unknown" },
      ],
    },
  });
  const noGog = await skeleton({
    checks: driveKeepChecksFor(fake.state, foundAt(null), {
      timeoutMilliseconds: 10_000,
      now,
    }),
  }).run(["doctor"]);
  expect(noGog).toMatchObject({
    exitCode: 3,
    data: {
      checks: [
        {
          id: "keep.client.present",
          status: "fail",
          repair: { applicability: "person" },
        },
        { status: "unknown" },
        { status: "unknown" },
      ],
    },
  });
});

test.each([
  ["a missing keep-folder", "drive-get-missing", 3],
  ["a Drive 429", "drive-get-rate-limited", 75],
] as const)(
  "%s, from gog's own exit code through the real programs capability, exits %d",
  async (_label, fixture, exitCode) => {
    const fake = fakeGogIn({ folder: { fixture } });
    settingsIn(fake.state, bothSettings);
    const result = await skeleton({
      checks: driveKeepChecksFor(fake.state, foundAt(fake.gog), {
        timeoutMilliseconds: 10_000,
        now,
      }),
    }).run(["doctor"]);
    expect(result.exitCode, result.message).toBe(exitCode);
    expect(result.message).toContain(
      exitCode === 3 ? "keep.folder.ready fail" : "keep.folder.ready unknown",
    );
  },
);
