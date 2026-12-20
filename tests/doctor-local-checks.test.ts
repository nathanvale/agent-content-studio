import { expect, test } from "bun:test";
import { localChecks } from "../src/doctor/local.ts";
import { FakeCheckout } from "./support/fakes/checkout.ts";
import { skeleton } from "./support/skeleton.ts";

async function lockedEntry(checkout: FakeCheckout) {
  const result = await skeleton({ checks: () => localChecks(checkout) }).run([
    "doctor",
    "--verbose",
  ]);
  return { message: result.message, exitCode: result.exitCode };
}

test.each([
  [undefined, "packages.locked unknown: bun.lock cannot be read."],
  [
    "{ not a lockfile",
    "packages.locked unknown: bun.lock holds a package list this tool cannot read.",
  ],
])(
  "an unreadable or unparseable bun.lock gives unknown, not fail",
  async (lockfile, expected) => {
    const result = await lockedEntry(new FakeCheckout({ lockfile }));
    expect(result.exitCode, result.message).toBe(75);
    expect(result.message).toContain(expected);
  },
);

test.each(["workspace:*", "link:made-up-local", "file:../made-up-local"])(
  "a root dependency declared as %s gives unknown with the reason, not a false fail",
  async (spec) => {
    const lockfile = `{
  "workspaces": { "": { "dependencies": { "made-up-local": "${spec}" } } },
  "packages": { "made-up-local": ["made-up-local@${spec}"] }
}`;
    const result = await lockedEntry(new FakeCheckout({ lockfile }));
    expect(result.exitCode, result.message).toBe(75);
    expect(result.message).toContain(
      `packages.locked unknown: made-up-local is declared as ${spec}, and packages.locked compares only packages installed from bun's store.`,
    );
  },
);

test("a legacy package name with capital letters is compared, not refused", async () => {
  const lockfile = `{
  "workspaces": { "": { "dependencies": { "JSONStream": "1.3.5" } } },
  "packages": { "JSONStream": ["JSONStream@1.3.5", "", {}, "sha512-made-up"] }
}`;
  const result = await lockedEntry(
    new FakeCheckout({
      lockfile,
      installed: new Map([
        [
          "JSONStream",
          "made-up/node_modules/.bun/JSONStream@1.3.5/node_modules/JSONStream",
        ],
      ]),
    }),
  );
  expect(result).toEqual({
    exitCode: 0,
    message:
      "Overall pass: 2 of 2 Setup checks pass. Every Setup check is listed below.",
  });
});

test.each([
  [
    { kind: "unfinished" },
    "tools.pinned unknown: mise ls did not finish within its time limit or wrote more output than this tool reads.",
  ],
  [
    { kind: "listed", exitCode: 0, stdout: "not json", stderr: "" },
    "tools.pinned unknown: mise ls printed a tool list this tool cannot read.",
  ],
] as const)(
  "mise that does not answer cleanly gives unknown: %o",
  async (tools, expected) => {
    const result = await lockedEntry(new FakeCheckout({ tools }));
    expect(result.exitCode, result.message).toBe(75);
    expect(result.message).toContain(expected);
  },
);

test("no pinned tools is a pass", async () => {
  const studio = skeleton({
    checks: () =>
      localChecks(
        new FakeCheckout({
          tools: { kind: "listed", exitCode: 0, stdout: "{}", stderr: "" },
        }),
      ),
  });
  expect(await studio.run(["doctor"])).toMatchObject({
    exitCode: 0,
    data: {
      checks: [
        { id: "tools.pinned", status: "pass", cause: "No tools are pinned." },
        { id: "packages.locked", status: "pass" },
      ],
    },
  });
});

test.each([
  '{"workspaces":{"":null},"packages":{}}',
  '{"workspaces":{"":[]},"packages":{}}',
])(
  "a root workspace that is not an object, as in %s, gives unknown, not pass",
  async (lockfile) => {
    const result = await lockedEntry(new FakeCheckout({ lockfile }));
    expect(result.exitCode, result.message).toBe(75);
    expect(result.message).toContain(
      "packages.locked unknown: bun.lock holds a package list this tool cannot read.",
    );
  },
);

test("a root workspace object with no dependencies is valid and passes", async () => {
  const studio = skeleton({
    checks: () =>
      localChecks(
        new FakeCheckout({ lockfile: '{"workspaces":{"":{}},"packages":{}}' }),
      ),
  });
  expect(await studio.run(["doctor"])).toMatchObject({
    exitCode: 0,
    data: {
      checks: [
        { id: "tools.pinned" },
        {
          id: "packages.locked",
          status: "pass",
          cause: "0 direct packages match bun.lock.",
        },
      ],
    },
  });
});
