import { expect, setDefaultTimeout, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { checkoutChecks } from "../src/commands/doctor-wiring.ts";
import type { ProgramRun } from "../src/doctor/rules.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

setDefaultTimeout(30_000);

const lockfile = `{
  "lockfileVersion": 3,
  "workspaces": { "": { "name": "made-up", "devDependencies": { "turbo": "2.11.13" } } },
  "packages": { "turbo": ["turbo@2.11.13", "", {}, "sha512-made-up"] },
}
`;

function stub(root: string, name: string, body: string): string {
  const path = join(root, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return path;
}

function storeEntry(root: string, entry: string): string {
  const folder = join(
    root,
    "node_modules",
    ".bun",
    entry,
    "node_modules",
    "turbo",
  );
  mkdirSync(folder, { recursive: true });
  return folder;
}

function outOfStepCheckout() {
  const root = testFolder("setup-wiring-");
  writeFileSync(join(root, "bun.lock"), lockfile);
  storeEntry(root, "turbo@2.11.13");
  symlinkSync(
    storeEntry(root, "turbo@2.10.0"),
    join(root, "node_modules", "turbo"),
  );
  const mise = stub(root, "made-up-mise", "echo '{}'");
  const bun = stub(
    root,
    "made-up-bun",
    `[ "$1 $2" = "install --frozen-lockfile" ] || exit 9\necho ran > made-up-bun-ran\nln -sfn "$PWD/node_modules/.bun/turbo@2.11.13/node_modules/turbo" node_modules/turbo`,
  );
  return { root, checks: checkoutChecks(root, mise, { bunPath: bun }) };
}

test("on a temporary checkout with a package out of step, setup runs bun install --frozen-lockfile through the program runner and doctor then exits 0", async () => {
  const { root, checks } = outOfStepCheckout();
  const studio = skeleton({ checks });
  expect(await studio.run(["doctor"])).toMatchObject({ exitCode: 3 });
  expect(await studio.run(["setup"])).toMatchObject({
    causeCode: "SUCCESS_COMPLETED",
    exitCode: 0,
    effects: { completed: ["packages.locked"] },
  });
  expect(existsSync(join(root, "made-up-bun-ran"))).toBe(true);
  expect(await studio.run(["doctor"])).toMatchObject({ exitCode: 0 });
});

test("a pinned tool that is not installed: setup runs mise install through the program runner and the tool then matches its pin", async () => {
  const root = testFolder("setup-wiring-");
  writeFileSync(join(root, "bun.lock"), lockfile);
  symlinkSync(
    storeEntry(root, "turbo@2.11.13"),
    join(root, "node_modules", "turbo"),
  );
  const pin = (ready: boolean) =>
    JSON.stringify({
      bun: [{ version: "1.4.5", installed: ready, active: ready }],
    });
  writeFileSync(join(root, "made-up-unready.json"), pin(false));
  writeFileSync(join(root, "made-up-ready.json"), pin(true));
  const mise = stub(
    root,
    "made-up-mise",
    `if [ "$1" = install ]; then touch made-up-mise-ran; exit 0; fi
if [ -f made-up-mise-ran ]; then cat made-up-ready.json; else cat made-up-unready.json; fi`,
  );
  const studio = skeleton({ checks: checkoutChecks(root, mise, {}) });
  expect(await studio.run(["setup"])).toMatchObject({
    causeCode: "SUCCESS_COMPLETED",
    effects: { completed: ["tools.pinned"] },
    data: { fixed: ["tools.pinned"] },
  });
  expect(existsSync(join(root, "made-up-mise-ran"))).toBe(true);
});

test("with no bun on PATH at start, the packages Fix runs the bun that mise install has just put in place", async () => {
  const root = testFolder("setup-wiring-");
  writeFileSync(join(root, "bun.lock"), lockfile);
  storeEntry(root, "turbo@2.11.13");
  symlinkSync(
    storeEntry(root, "turbo@2.10.0"),
    join(root, "node_modules", "turbo"),
  );
  const pin = (ready: boolean) =>
    JSON.stringify({
      bun: [{ version: "1.4.5", installed: ready, active: ready }],
    });
  writeFileSync(join(root, "made-up-unready.json"), pin(false));
  writeFileSync(join(root, "made-up-ready.json"), pin(true));
  const bun = stub(
    root,
    "made-up-bun",
    `[ "$1 $2" = "install --frozen-lockfile" ] || exit 9\necho ran > made-up-bun-ran\nln -sfn "$PWD/node_modules/.bun/turbo@2.11.13/node_modules/turbo" node_modules/turbo`,
  );
  const mise = stub(
    root,
    "made-up-mise",
    `if [ "$1" = install ]; then touch made-up-mise-ran; exit 0; fi
if [ "$1" = which ]; then [ -f made-up-mise-ran ] || exit 1; echo "${bun}"; exit 0; fi
if [ -f made-up-mise-ran ]; then cat made-up-ready.json; else cat made-up-unready.json; fi`,
  );
  const studio = skeleton({
    checks: checkoutChecks(root, mise, { bunPath: null }),
  });
  expect(await studio.run(["setup"])).toMatchObject({
    causeCode: "SUCCESS_COMPLETED",
    effects: { completed: ["packages.locked", "tools.pinned"] },
    data: { fixed: ["tools.pinned", "packages.locked"] },
  });
  expect(existsSync(join(root, "made-up-bun-ran"))).toBe(true);
  expect(await studio.run(["doctor"])).toMatchObject({ exitCode: 0 });
});

test("setup plan on the same checkout lists bun install --frozen-lockfile, runs no program and changes nothing", async () => {
  const { root, checks } = outOfStepCheckout();
  const studio = skeleton({ checks });
  const plain = await studio.runPlain(["setup", "plan"]);
  expect(plain.exitCode, plain.stderr).toBe(0);
  expect(plain.stdout).toContain(
    "packages.locked: bun install --frozen-lockfile",
  );
  expect(existsSync(join(root, "made-up-bun-ran"))).toBe(false);
  expect(await studio.run(["doctor"])).toMatchObject({ exitCode: 3 });
});

test("a bun that is not on PATH leaves the fix unconfirmed rather than claiming a change", async () => {
  const root = testFolder("setup-wiring-");
  writeFileSync(join(root, "bun.lock"), lockfile);
  symlinkSync(
    storeEntry(root, "turbo@2.10.0"),
    join(root, "node_modules", "turbo"),
  );
  const studio = skeleton({
    checks: checkoutChecks(root, stub(root, "made-up-mise", "echo '{}'"), {
      bunPath: null,
    }),
  });
  const result = await studio.run(["setup"]);
  expect(result).toMatchObject({
    causeCode: "DOMAIN_CHANGE_UNCONFIRMED",
    effects: { uncertain: ["packages.locked"] },
  });
  expect(result.message).toContain("bun is not on PATH");
});

test("the real bun restores a missing local tarball package with --frozen-lockfile, and doctor then exits 0", async () => {
  const root = testFolder("setup-real-bun-");
  const bun = Bun.which("bun");
  if (bun === null)
    throw new Error("This test runs under bun, so bun is on PATH.");
  mkdirSync(join(root, "made-up-dep", "package"), { recursive: true });
  writeFileSync(
    join(root, "made-up-dep", "package", "package.json"),
    '{ "name": "made-up-dep", "version": "1.0.0" }\n',
  );
  const tar = Bun.spawnSync(
    ["tar", "-czf", "made-up-dep-1.0.0.tgz", "-C", "made-up-dep", "package"],
    { cwd: root },
  );
  expect(tar.exitCode, tar.stderr.toString()).toBe(0);
  writeFileSync(join(root, "bunfig.toml"), '[install]\nlinker = "isolated"\n');
  writeFileSync(
    join(root, "package.json"),
    '{ "name": "made-up", "dependencies": { "made-up-dep": "./made-up-dep-1.0.0.tgz" } }\n',
  );
  const first = Bun.spawnSync([bun, "install"], { cwd: root, timeout: 20_000 });
  expect(first.exitCode, first.stderr.toString()).toBe(0);
  rmSync(join(root, "node_modules"), { recursive: true });
  const studio = skeleton({
    checks: checkoutChecks(root, stub(root, "made-up-mise", "echo '{}'"), {
      bunPath: bun,
    }),
  });
  expect(await studio.run(["doctor"])).toMatchObject({ exitCode: 3 });
  expect(await studio.run(["setup"])).toMatchObject({
    causeCode: "SUCCESS_COMPLETED",
  });
  expect(await studio.run(["doctor"])).toMatchObject({ exitCode: 0 });
});

test("mise which output from a run whose end is not confirmed is not used as bun's path", async () => {
  const root = testFolder("setup-wiring-");
  const requests: string[] = [];
  const change: ProgramRun = (request) => {
    requests.push(String(request.executable));
    return Promise.resolve({
      kind: "ran",
      stdout: "/made-up/bin/bun\n",
      stderr: "",
      exitCode: 0,
      terminationConfirmed: false,
      outputTruncated: false,
    });
  };
  const checks = checkoutChecks(root, join(root, "made-up-mise"), {
    bunPath: null,
  })(() => Promise.reject(new Error("no inspect in this test")));
  const fix = checks.find((check) => check.id === "packages.locked")?.fix;
  expect(await fix?.run(change)).toEqual({
    kind: "unconfirmed",
    cause:
      "bun is not on PATH, and Content Studio cannot tell whether mise has it: mise which bun left a process running after it exited, so Content Studio cannot trust its answer.",
  });
  expect(requests).toEqual([join(root, "made-up-mise")]);
});

test("a Fix that fails with more output than Setup reads does not pass off the cut-short text as its last words", async () => {
  const root = testFolder("setup-wiring-");
  writeFileSync(join(root, "bun.lock"), lockfile);
  storeEntry(root, "turbo@2.11.13");
  const mise = stub(root, "made-up-mise", "echo '{}'");
  const bun = stub(
    root,
    "made-up-bun",
    "head -c 2000000 /dev/zero | tr '\\0' 'x' >&2\nexit 1",
  );
  const studio = skeleton({
    checks: checkoutChecks(root, mise, { bunPath: bun }),
  });
  const { message } = await studio.run(["setup"]);
  expect(message).toContain(
    "exited 1: it printed more than Setup reads, so its last words are missing",
  );
  expect(message).not.toContain("xxxx");
});
