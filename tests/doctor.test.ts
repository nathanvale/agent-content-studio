import { expect, test } from "bun:test";
import { runChecks } from "../src/doctor/rules.ts";
import type { Check, CheckReport } from "../src/doctor/rules.ts";
import { localChecks } from "../src/doctor/local.ts";
import {
  FakeCheckout,
  installedAsLocked,
  pinnedBun,
} from "./support/fakes/checkout.ts";
import { skeleton } from "./support/skeleton.ts";

const endsInSetup: unknown = expect.stringMatching(
  / agent-content-studio setup$/,
);

const setupRepair = { applicability: "setup", action: endsInSetup };

const turboOutOfStep = new Map([
  ...installedAsLocked,
  ["turbo", "made-up/node_modules/.bun/turbo@2.10.0/node_modules/turbo"],
]);

function oneCheck(finding: CheckReport) {
  return () => [
    {
      id: "tools.pinned",
      requires: [],
      look: () => Promise.resolve(finding),
    } as const,
  ];
}

test("on a ready checkout, doctor exits 0 and --json lists tools.pinned and packages.locked as pass", async () => {
  const studio = skeleton({ checks: () => localChecks(new FakeCheckout()) });
  const result = await studio.run(["doctor"]);
  expect(result).toMatchObject({
    commandIdentity: "agent-content-studio.doctor",
    causeCode: "SUCCESS_UNCHANGED",
    exitCode: 0,
    data: {
      status: "pass",
      checks: [
        {
          id: "tools.pinned",
          port: "tools",
          status: "pass",
          repair: null,
        },
        {
          id: "packages.locked",
          port: "packages",
          status: "pass",
          repair: null,
        },
      ],
    },
  });
});

test("a package out of step with bun.lock fails packages.locked with a setup repair ending in agent-content-studio setup, and doctor exits 3", async () => {
  const studio = skeleton({
    checks: () => localChecks(new FakeCheckout({ installed: turboOutOfStep })),
  });
  expect(await studio.run(["doctor"])).toMatchObject({
    causeCode: "DOMAIN_SETUP_CHECK_FAILED",
    exitCode: 3,
    data: {
      status: "fail",
      checks: [
        { id: "tools.pinned", status: "pass" },
        {
          id: "packages.locked",
          port: "packages",
          status: "fail",
          cause: "1 of 3 direct packages differ from bun.lock: turbo.",
          repair: setupRepair,
        },
      ],
    },
  });
});

test("a pinned kernel commit that is not the installed one fails packages.locked", async () => {
  const studio = skeleton({
    checks: () =>
      localChecks(
        new FakeCheckout({
          installed: new Map([
            ...installedAsLocked,
            [
              "agent-cli-kernel",
              "made-up/node_modules/.bun/agent-cli-kernel@github+nathanvale+agent-cli-kernel+64e0faa+05dc2053f5336d74/node_modules/agent-cli-kernel",
            ],
          ]),
        }),
      ),
  });
  expect(await studio.run(["doctor"])).toMatchObject({
    exitCode: 3,
    data: {
      checks: [
        { id: "tools.pinned", status: "pass" },
        {
          id: "packages.locked",
          status: "fail",
          cause:
            "1 of 3 direct packages differ from bun.lock: agent-cli-kernel.",
        },
      ],
    },
  });
});

test("a pinned tool that is not installed fails tools.pinned with a setup repair", async () => {
  const studio = skeleton({
    checks: () => localChecks(new FakeCheckout({ tools: pinnedBun(false) })),
  });
  expect(await studio.run(["doctor"])).toMatchObject({
    exitCode: 3,
    data: {
      checks: [
        {
          id: "tools.pinned",
          status: "fail",
          cause: "bun 1.4.5 pinned in mise.toml, not installed or not active.",
          repair: setupRepair,
        },
        { id: "packages.locked", status: "unknown" },
      ],
    },
  });
});

test("a check whose requirement fails reports unknown, waiting on that check, not a second fail, and never looks", async () => {
  const checkout = new FakeCheckout({
    tools: { kind: "missing" },
    installed: turboOutOfStep,
  });
  const studio = skeleton({ checks: () => localChecks(checkout) });
  expect(await studio.run(["doctor"])).toMatchObject({
    causeCode: "DOMAIN_SETUP_CHECK_FAILED",
    exitCode: 3,
    data: {
      status: "fail",
      checks: [
        {
          id: "tools.pinned",
          status: "fail",
          repair: {
            applicability: "person",
            action: endsInSetup,
          },
        },
        {
          id: "packages.locked",
          status: "unknown",
          cause: "waiting on: tools.pinned",
          repair: { applicability: "wait" },
        },
      ],
    },
  });
  expect(checkout.asked).toEqual(["tools"]);
});

test("mise that cannot list the pins gives unknown, exit 75 with a retry, and the message names what waits", async () => {
  const studio = skeleton({
    checks: () =>
      localChecks(
        new FakeCheckout({
          tools: {
            kind: "listed",
            exitCode: 1,
            stdout: "",
            stderr: "mise ERROR made-up config is not trusted\n",
          },
        }),
      ),
  });
  const result = await studio.run(["doctor"]);
  expect(result).toMatchObject({
    causeCode: "TRANSIENT_NOT_STARTED",
    exitCode: 75,
    next: { kind: "retry" },
    retryDelayMilliseconds: 10_000,
    data: null,
  });
  expect(result.message).toBe(
    "Overall unknown: 0 of 2 Setup checks pass. [tools] tools.pinned unknown: mise ls exited 1: mise ERROR made-up config is not trusted Next (wait): Fix what the cause names, then run agent-content-studio doctor. [packages] packages.locked unknown: waiting on: tools.pinned Next (wait): Repair tools.pinned first, then run agent-content-studio doctor.",
  );
});

test("a look that throws reports unknown for that check and doctor still evaluates the rest", async () => {
  const studio = skeleton({
    checks: () => [
      {
        id: "tools.pinned",
        requires: [],
        look: () => Promise.reject(new Error("made-up crash")),
      },
      {
        id: "packages.locked",
        requires: [],
        look: () =>
          Promise.resolve({ status: "pass", cause: "fine", repair: null }),
      },
    ],
  });
  const result = await studio.run(["doctor", "--verbose"]);
  expect(result).toMatchObject({
    exitCode: 75,
    causeCode: "TRANSIENT_NOT_STARTED",
  });
  expect(result.message).toContain(
    "[tools] tools.pinned unknown: tools.pinned could not tell: made-up crash",
  );
  expect(result.message).toContain("[packages] packages.locked pass: fine");
});

type Accepts<T, V> = V extends T ? "accepted" : "refused";
type CheckId = Check["id"];

test("check IDs are a closed literal union, so a typo fails to compile", () => {
  "accepted" satisfies Accepts<CheckId, "packages.locked">;
  "refused" satisfies Accepts<CheckId, "packages.lockd">;
});

test.each([
  ["pass", "SUCCESS_UNCHANGED", 0],
  ["warn", "SUCCESS_UNCHANGED", 0],
  ["not set up", "SUCCESS_UNCHANGED", 0],
  ["fail", "DOMAIN_SETUP_CHECK_FAILED", 3],
  ["unknown", "TRANSIENT_NOT_STARTED", 75],
] as const)(
  "overall %s gives %s and exit %d",
  async (status, causeCode, exitCode) => {
    const findings = {
      pass: { status: "pass", cause: "made up", repair: null },
      warn: {
        status: "warn",
        cause: "made up",
        repair: { applicability: "person", action: "Act soon" },
      },
      "not set up": {
        status: "not set up",
        cause: "made up",
        repair: { applicability: "none", action: "Ask for it" },
      },
      fail: {
        status: "fail",
        cause: "made up",
        repair: { applicability: "setup", action: "Run setup" },
      },
      unknown: {
        status: "unknown",
        cause: "made up",
        repair: { applicability: "wait", action: "Wait" },
      },
    } as const satisfies Record<typeof status, CheckReport>;
    const studio = skeleton({ checks: oneCheck(findings[status]) });
    expect(await studio.run(["doctor"])).toMatchObject({ causeCode, exitCode });
  },
);

test("worst wins: fail beats unknown, unknown beats warn, warn beats not set up", async () => {
  const run = (statuses: readonly CheckReport[]) =>
    skeleton({
      checks: () =>
        statuses.map((finding, index) => ({
          id: index === 0 ? "tools.pinned" : "packages.locked",
          requires: [],
          look: () => Promise.resolve(finding),
        })),
    }).run(["doctor", "--verbose"]);
  const unknown = {
    status: "unknown",
    cause: "x",
    repair: { applicability: "wait", action: "Wait" },
  } as const;
  const fail = {
    status: "fail",
    cause: "x",
    repair: { applicability: "setup", action: "Run setup" },
  } as const;
  const warn = {
    status: "warn",
    cause: "x",
    repair: { applicability: "person", action: "Act" },
  } as const;
  const notSetUp = {
    status: "not set up",
    cause: "x",
    repair: { applicability: "none", action: "Ask" },
  } as const;
  expect(
    (
      await Promise.all([
        run([unknown, fail]),
        run([warn, unknown]),
        run([notSetUp, warn]),
      ])
    ).map((result) => result.message.split(":")[0]),
  ).toEqual(["Overall fail", "Overall unknown", "Overall warn"]);
});

test("--help prints the status to exit table", async () => {
  const ran = await skeleton().runPlain(["doctor", "--help"]);
  const help = ran.stdout.replaceAll(/\s+/g, " ");
  expect({ exitCode: ran.exitCode, stderr: ran.stderr }).toEqual({
    exitCode: 0,
    stderr: "",
  });
  for (const line of [
    "overall pass, warn, not set up exits 0 (SUCCESS_UNCHANGED)",
    "overall fail exits 3 (DOMAIN_SETUP_CHECK_FAILED)",
    "overall unknown exits 75 (TRANSIENT_NOT_STARTED)",
  ])
    expect(help).toContain(line);
});

test("the human view shows only rows that are not pass, grouped by Port; --verbose shows every row", async () => {
  const studio = skeleton({
    checks: () => localChecks(new FakeCheckout({ installed: turboOutOfStep })),
  });
  const plain = await studio.runPlain(["doctor"]);
  const verbose = await studio.runPlain(["doctor", "--verbose"]);
  expect({ exitCode: plain.exitCode, stdout: plain.stdout }).toEqual({
    exitCode: 3,
    stdout: "",
  });
  expect(plain.stderr).toBe(
    "agent-content-studio: Overall fail: 1 of 2 Setup checks pass. [packages] packages.locked fail: 1 of 3 direct packages differ from bun.lock: turbo. Next (setup): Install the locked packages: run agent-content-studio setup. [DOMAIN_SETUP_CHECK_FAILED]\nRepair: Apply the repair of each failing Setup check listed above: do a person repair yourself, then run agent-content-studio setup\n",
  );
  expect(verbose.stderr).toContain(
    "[tools] tools.pinned pass: bun 1.4.5 matches its pin. [packages] packages.locked fail",
  );
});

test("a ready checkout prints only the headline without --json, and one line per Setup check with --verbose", async () => {
  const studio = skeleton({ checks: () => localChecks(new FakeCheckout()) });
  expect(await studio.runPlain(["doctor"])).toEqual({
    exitCode: 0,
    stdout: "Overall pass: 2 of 2 Setup checks pass.\n",
    stderr: "",
  });
  expect((await studio.runPlain(["doctor", "--verbose"])).stdout).toBe(
    [
      "Overall pass: 2 of 2 Setup checks pass. Every Setup check is listed below.",
      "  [tools] tools.pinned pass: bun 1.4.5 matches its pin.",
      "  [packages] packages.locked pass: 3 direct packages match bun.lock.",
      "",
    ].join("\n"),
  );
});

const warned = {
  status: "warn",
  cause: "made-up client in Testing",
  repair: { applicability: "person", action: "Move it to In production" },
} as const;

test("on success the human view prints one line for each Setup check that is not pass, grouped by Port", async () => {
  const studio = skeleton({
    checks: () => [
      {
        id: "tools.pinned",
        requires: [],
        look: () =>
          Promise.resolve({ status: "pass", cause: "fine", repair: null }),
      },
      {
        id: "packages.locked",
        requires: [],
        look: () => Promise.resolve(warned),
      },
    ],
  });
  expect(await studio.runPlain(["doctor"])).toEqual({
    exitCode: 0,
    stdout:
      "Overall warn: 1 of 2 Setup checks pass.\n  [packages] packages.locked warn: made-up client in Testing Next (person): Move it to In production.\n",
    stderr: "",
  });
});

test("a human line longer than the kernel prints is cut with a pointer to --json", async () => {
  const studio = skeleton({
    checks: oneCheck({ ...warned, cause: "x".repeat(3000) }),
  });
  const lines = (await studio.runPlain(["doctor"])).stdout.split("\n");
  expect(lines[1]?.length).toBeLessThanOrEqual(2000);
  expect(lines[1]).toEndWith(" (cut; --json holds the full text)");
});

test("a warn requirement counts as satisfied, so its dependent still runs", async () => {
  const studio = skeleton({
    checks: () => [
      {
        id: "tools.pinned",
        requires: [],
        look: () => Promise.resolve(warned),
      },
      {
        id: "packages.locked",
        requires: ["tools.pinned"],
        look: () =>
          Promise.resolve({ status: "pass", cause: "ran", repair: null }),
      },
    ],
  });
  expect(await studio.run(["doctor"])).toMatchObject({
    exitCode: 0,
    data: {
      status: "warn",
      checks: [
        { id: "tools.pinned", status: "warn" },
        { id: "packages.locked", status: "pass", cause: "ran" },
      ],
    },
  });
});

test("every look receives the run's abort signal", async () => {
  const seen: unknown[] = [];
  const studio = skeleton({
    checks: () => [
      {
        id: "tools.pinned",
        requires: [],
        look: (signal) => {
          seen.push(signal);
          return Promise.resolve({ status: "pass", cause: "ok", repair: null });
        },
      },
    ],
  });
  await studio.run(["doctor"]);
  expect(seen).toEqual([expect.any(AbortSignal)]);
});

test("a Setup check listed twice, or before its requirement, is refused", async () => {
  const pass = () =>
    Promise.resolve({ status: "pass", cause: "ok", repair: null } as const);
  const refusalOf = (checks: readonly Check[]) =>
    runChecks(checks, new AbortController().signal).then(
      () => "ran",
      (error: unknown) => (error instanceof Error ? error.message : "thrown"),
    );
  expect(
    await refusalOf([
      { id: "tools.pinned", requires: [], look: pass },
      { id: "tools.pinned", requires: [], look: pass },
    ]),
  ).toBe("Setup check tools.pinned is listed twice.");
  expect(
    await refusalOf([
      { id: "packages.locked", requires: ["tools.pinned"], look: pass },
    ]),
  ).toBe(
    "Setup check packages.locked requires tools.pinned, which is not listed before it.",
  );
});
