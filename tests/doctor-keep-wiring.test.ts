import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setupChecksFrom } from "../src/commands/doctor-wiring.ts";
import { driveKeepChecksFor } from "../src/commands/keep-wiring.ts";
import { localChecks } from "../src/doctor/local.ts";
import { FakeCheckout } from "./support/fakes/checkout.ts";
import {
  handMadeFixture,
  keepAccount,
  keepFolder,
} from "./support/fakes/keep-checks-gog.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

setDefaultTimeout(30_000);

const now = () => Date.parse("2026-12-20T09:00:00Z");

function handMadeStdout(name: string): string {
  const raw: unknown = JSON.parse(readFileSync(handMadeFixture, "utf8"));
  const stdout: unknown = Reflect.get(
    Object(Reflect.get(Object(Reflect.get(Object(raw), "outputs")), name)),
    "stdout",
  );
  if (typeof stdout !== "string")
    throw new Error(`The hand-made fixture has no ${name} stdout.`);
  return stdout;
}

function stubGog(account: "answer" | "sleep"): {
  readonly state: string;
  readonly gog: string;
  readonly calls: () => string[];
} {
  const root = testFolder("doctor-keep-wiring-");
  const state = join(root, "state");
  const said = (name: string, file: string) => {
    writeFileSync(join(root, file), handMadeStdout(name));
    return `cat "${join(root, file)}"`;
  };
  const checkAnswer =
    account === "sleep"
      ? "exec sleep 5"
      : said("auth-list-check", "check.json");
  const gog = join(root, "made-up-gog");
  writeFileSync(
    gog,
    [
      "#!/bin/sh",
      `echo "$*" >> "${join(root, "calls")}"`,
      'case "$*" in',
      `  *"auth status"*) ${said("auth-status", "status.json")} ;;`,
      `  *"--check"*) ${checkAnswer} ;;`,
      `  *"auth list"*) ${said("auth-list", "list.json")} ;;`,
      `  *"drive get"*) ${said("drive-get-folder", "folder.json")} ;;`,
      '  *) echo "made-up gog has no answer for $*" >&2; exit 64 ;;',
      "esac",
      "",
    ].join("\n"),
    { mode: 0o755 },
  );
  return {
    state,
    gog,
    calls: () => readFileSync(join(root, "calls"), "utf8").trim().split("\n"),
  };
}

function settingsIn(state: string, settings: Record<string, string>): void {
  mkdirSync(state, { recursive: true });
  writeFileSync(join(state, "settings.json"), JSON.stringify(settings));
}

const bothSettings = { "keep-account": keepAccount, "keep-folder": keepFolder };

test("the drive Keep Adapter's checks run gog through the kernel's programs, after the checkout's checks, and a ready Keep exits 0", async () => {
  const stub = stubGog("answer");
  settingsIn(stub.state, bothSettings);
  const result = await skeleton({
    checks: setupChecksFrom(
      () => localChecks(new FakeCheckout()),
      driveKeepChecksFor(stub.state, stub.gog, {
        timeoutMilliseconds: 10_000,
        now,
      }),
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
  expect(stub.calls().filter((call) => !call.includes("--no-input"))).toEqual(
    [],
  );
});

test("a sign-in check that runs past its time limit through the real programs capability gives unknown and exit 75", async () => {
  const stub = stubGog("sleep");
  settingsIn(stub.state, bothSettings);
  const result = await skeleton({
    checks: driveKeepChecksFor(stub.state, stub.gog, {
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
  const stub = stubGog("answer");
  settingsIn(stub.state, {});
  const unset = await skeleton({
    checks: driveKeepChecksFor(stub.state, stub.gog, {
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
    checks: driveKeepChecksFor(stub.state, null, {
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
