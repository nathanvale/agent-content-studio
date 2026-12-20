import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkoutChecks } from "../src/commands/doctor-wiring.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

setDefaultTimeout(30_000);

const lockfile = `{
  "lockfileVersion": 3,
  "workspaces": { "": { "name": "made-up", "devDependencies": { "turbo": "2.11.13" } } },
  "packages": { "turbo": ["turbo@2.11.13", "", {}, "sha512-made-up"] },
}
`;

function stubMise(root: string, body: string): string {
  const path = join(root, "made-up-mise");
  writeFileSync(path, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return path;
}

function madeUpCheckout(storeEntry: string, lock: string | Uint8Array) {
  const root = testFolder("doctor-wiring-");
  writeFileSync(join(root, "bun.lock"), lock);
  const store = join(
    root,
    "node_modules",
    ".bun",
    storeEntry,
    "node_modules",
    "turbo",
  );
  mkdirSync(store, { recursive: true });
  symlinkSync(store, join(root, "node_modules", "turbo"));
  return root;
}

async function doctorIn(checks: ReturnType<typeof checkoutChecks>) {
  const result = await skeleton({ checks }).run(["doctor", "--verbose"]);
  return {
    exitCode: result.exitCode,
    message: result.message,
    data: result.data,
  };
}

test("this repository's own bun.lock and node_modules pass packages.locked", async () => {
  const root = join(import.meta.dir, "..");
  const mise = stubMise(testFolder("doctor-wiring-mise-"), "echo '{}'");
  expect(await doctorIn(checkoutChecks(root, mise))).toMatchObject({
    exitCode: 0,
    data: {
      status: "pass",
      checks: [
        { id: "tools.pinned", status: "pass" },
        { id: "packages.locked", status: "pass" },
      ],
    },
  });
});

test("the real mise reads this repository's pins without an unknown", async () => {
  const root = join(import.meta.dir, "..");
  const result = await doctorIn(checkoutChecks(root, Bun.which("mise")));
  const passed = { status: "pass" };
  const setupFail = { status: "fail", repair: { applicability: "setup" } };
  expect(result.data, result.message).toMatchObject({
    checks: [
      { id: "tools.pinned", ...(result.exitCode === 0 ? passed : setupFail) },
      { id: "packages.locked" },
    ],
  });
});

test("a package linked to the wrong store entry fails packages.locked", async () => {
  const root = madeUpCheckout("turbo@2.10.0", lockfile);
  const result = await doctorIn(
    checkoutChecks(root, stubMise(root, "echo '{}'")),
  );
  expect(result).toMatchObject({
    exitCode: 3,
    data: {
      checks: [
        { id: "tools.pinned", status: "pass" },
        {
          id: "packages.locked",
          status: "fail",
          cause: "1 of 1 direct packages differ from bun.lock: turbo.",
        },
      ],
    },
  });
});

test("the same folder linked to the locked store entry passes", async () => {
  const root = madeUpCheckout("turbo@2.11.13", lockfile);
  expect(
    await doctorIn(checkoutChecks(root, stubMise(root, "echo '{}'"))),
  ).toMatchObject({ exitCode: 0 });
});

test("mise that runs past its time limit gives unknown, not exited null", async () => {
  const root = madeUpCheckout("turbo@2.11.13", lockfile);
  const result = await doctorIn(
    checkoutChecks(root, stubMise(root, "exec sleep 5"), {
      timeoutMilliseconds: 200,
    }),
  );
  expect(result.exitCode, result.message).toBe(75);
  expect(result.message).toContain(
    "tools.pinned unknown: mise ls did not finish within its time limit or wrote more output than this tool reads.",
  );
});

test("a bun.lock that is not UTF-8 text gives unknown through the strict decoder", async () => {
  const root = madeUpCheckout(
    "turbo@2.11.13",
    new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]),
  );
  const result = await doctorIn(
    checkoutChecks(root, stubMise(root, "echo '{}'")),
  );
  expect(result.exitCode, result.message).toBe(75);
  expect(result.message).toContain(
    "packages.locked unknown: bun.lock cannot be read.",
  );
});

test("a link that stops at the store entry's node_modules, short of the package folder, fails packages.locked", async () => {
  const root = testFolder("doctor-wiring-");
  writeFileSync(join(root, "bun.lock"), lockfile);
  const entry = join(
    root,
    "node_modules",
    ".bun",
    "turbo@2.11.13",
    "node_modules",
  );
  mkdirSync(join(entry, "turbo"), { recursive: true });
  symlinkSync(entry, join(root, "node_modules", "turbo"));
  const result = await doctorIn(
    checkoutChecks(root, stubMise(root, "echo '{}'")),
  );
  expect(result.exitCode, result.message).toBe(3);
  expect(result.message).toContain(
    "packages.locked fail: 1 of 1 direct packages differ from bun.lock: turbo.",
  );
});

test("mise that cannot start gives unknown naming why, not a time limit", async () => {
  const root = madeUpCheckout("turbo@2.11.13", lockfile);
  const notExecutable = join(root, "made-up-mise");
  writeFileSync(notExecutable, "#!/bin/sh\necho '{}'\n", { mode: 0o644 });
  const result = await doctorIn(checkoutChecks(root, notExecutable));
  expect(result.exitCode, result.message).toBe(75);
  expect(result.message).toContain("tools.pinned unknown: mise did not start");
  expect(result.message).not.toContain("time limit");
});
