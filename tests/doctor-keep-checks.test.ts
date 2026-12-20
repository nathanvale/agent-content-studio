import { describe, expect, test } from "bun:test";
import { runChecks } from "../src/doctor/rules.ts";
import { driveKeepChecks } from "../src/drive/keep-checks.ts";
import { FakeKeep } from "./support/fakes/keep.ts";
import {
  HandMadeGog,
  keepAccount,
  keepFolder,
} from "./support/fakes/keep-checks-gog.ts";
import { skeleton } from "./support/skeleton.ts";

const now = Date.parse("2026-12-20T09:00:00Z");

type Script = ConstructorParameters<typeof HandMadeGog>[0];
type Tools = Parameters<typeof driveKeepChecks>[0];

const endsInSetup: unknown = expect.stringMatching(
  / agent-content-studio setup$/,
);
const endsInClientFile: unknown = expect.stringMatching(
  / agent-content-studio setup --google-client <the client file>$/,
);
const anyText: unknown = expect.any(String);
const containing = (text: string): unknown => expect.stringContaining(text);
const endsInDoctor: unknown = expect.stringMatching(
  / agent-content-studio doctor$/,
);

function checksOver(gog: HandMadeGog, tools: Partial<Tools> = {}) {
  return driveKeepChecks({
    account: { ok: true, value: keepAccount },
    folder: { ok: true, value: keepFolder },
    gog: gog.gog,
    now: () => now,
    timeoutMilliseconds: 10_000,
    ...tools,
  });
}

async function reportOf(script: Script, tools: Partial<Tools> = {}) {
  const gog = new HandMadeGog(script);
  const report = await runChecks(
    checksOver(gog, tools),
    new AbortController().signal,
  );
  return { gog, report };
}

async function exitOf(script: Script) {
  const result = await skeleton({
    checks: () => checksOver(new HandMadeGog(script)),
  }).run(["doctor", "--verbose"]);
  return { exitCode: result.exitCode, message: result.message };
}

const waitRepair = { applicability: "wait", action: endsInDoctor };

describe("the drive Keep Adapter's Setup checks, driven by hand-made gog fixtures", () => {
  test("a ready Keep passes keep.client.present, keep.account.signed-in and keep.folder.ready in dependency order, and doctor exits 0", async () => {
    const { report } = await reportOf({});
    const seen: unknown = report;
    expect(seen).toEqual({
      status: "pass",
      checks: [
        {
          id: "keep.client.present",
          port: "keep",
          status: "pass",
          cause: anyText,
          repair: null,
        },
        {
          id: "keep.account.signed-in",
          port: "keep",
          status: "pass",
          cause: anyText,
          repair: null,
        },
        {
          id: "keep.folder.ready",
          port: "keep",
          status: "pass",
          cause: anyText,
          repair: null,
        },
      ],
    });
    expect(await exitOf({})).toMatchObject({ exitCode: 0 });
  });

  test("a different signed-in account fails keep.account.signed-in with a setup repair, and keep.folder.ready waits on it", async () => {
    const { report, gog } = await reportOf({
      account: "auth-list-check-other-account",
    });
    expect(report).toMatchObject({
      status: "fail",
      checks: [
        { id: "keep.client.present", status: "pass" },
        {
          id: "keep.account.signed-in",
          status: "fail",
          cause: containing("different account"),
          repair: { applicability: "setup", action: endsInSetup },
        },
        {
          id: "keep.folder.ready",
          status: "unknown",
          cause: "waiting on: keep.account.signed-in",
        },
      ],
    });
    expect(gog.calls.some(({ args }) => args.includes("drive"))).toBe(false);
    expect(
      await exitOf({ account: "auth-list-check-other-account" }),
    ).toMatchObject({ exitCode: 3 });
  });

  test("a sign-in that Google refused as expired or revoked fails keep.account.signed-in with a setup repair", async () => {
    const { report } = await reportOf({ account: "auth-list-check-expired" });
    expect(report.checks[1]).toMatchObject({
      id: "keep.account.signed-in",
      status: "fail",
      repair: { applicability: "setup", action: endsInSetup },
    });
  });

  test("a read-only keep-folder fails keep.folder.ready with a person repair, and doctor exits 3", async () => {
    const { report } = await reportOf({ folder: "drive-get-folder-read-only" });
    expect(report).toMatchObject({
      status: "fail",
      checks: [
        { id: "keep.client.present", status: "pass" },
        { id: "keep.account.signed-in", status: "pass" },
        {
          id: "keep.folder.ready",
          status: "fail",
          cause: containing("can only read"),
          repair: { applicability: "person", action: endsInSetup },
        },
      ],
    });
    expect(
      await exitOf({ folder: "drive-get-folder-read-only" }),
    ).toMatchObject({ exitCode: 3 });
  });

  test("a missing keep-folder fails keep.folder.ready with a setup repair, and doctor exits 3", async () => {
    const { report } = await reportOf({ folder: "drive-get-missing" });
    expect(report.checks[2]).toMatchObject({
      id: "keep.folder.ready",
      status: "fail",
      repair: { applicability: "setup", action: endsInSetup },
    });
    expect(await exitOf({ folder: "drive-get-missing" })).toMatchObject({
      exitCode: 3,
    });
  });

  test("a keep-folder check that runs past its time limit gives unknown with a wait repair, and doctor exits 75", async () => {
    const { report } = await reportOf({ folder: "timeout" });
    expect(report).toMatchObject({
      status: "unknown",
      checks: [
        { status: "pass" },
        { status: "pass" },
        {
          id: "keep.folder.ready",
          status: "unknown",
          cause: containing("10-second time limit"),
          repair: waitRepair,
        },
      ],
    });
    const ran = await exitOf({ folder: "timeout" });
    expect(ran.exitCode, ran.message).toBe(75);
    expect(ran.message).toContain("keep.folder.ready unknown");
  });

  test("a sign-in check that runs past its time limit gives unknown, and the folder check waits on it", async () => {
    const { report } = await reportOf({ account: "timeout" });
    expect(report.checks.slice(1)).toMatchObject([
      {
        id: "keep.account.signed-in",
        status: "unknown",
        cause: containing("10-second time limit"),
        repair: waitRepair,
      },
      {
        id: "keep.folder.ready",
        status: "unknown",
        cause: "waiting on: keep.account.signed-in",
      },
    ]);
  });

  test.each([
    ["a Drive 429", "drive-get-rate-limited", "429"],
    ["a Drive 403", "drive-get-denied", "403"],
    ["being offline", "drive-get-offline", "could not reach Drive"],
  ] as const)(
    "%s gives keep.folder.ready unknown with a wait repair, never fail, and doctor exits 75",
    async (_label, folder, named) => {
      const { report } = await reportOf({ folder });
      expect(report.checks[2]).toMatchObject({
        id: "keep.folder.ready",
        status: "unknown",
        cause: containing(named),
        repair: waitRepair,
      });
      expect(await exitOf({ folder })).toMatchObject({ exitCode: 75 });
    },
  );

  test("being offline while checking the sign-in gives keep.account.signed-in unknown, not fail", async () => {
    const { report } = await reportOf({ account: "auth-list-check-offline" });
    expect(report.checks[1]).toMatchObject({
      id: "keep.account.signed-in",
      status: "unknown",
      cause: containing("no such host"),
      repair: waitRepair,
    });
  });

  test("gog with no Google client fails keep.client.present with a person repair, and the network checks wait without calling gog", async () => {
    const { report, gog } = await reportOf({ client: "auth-status-no-client" });
    expect(report).toMatchObject({
      status: "fail",
      checks: [
        {
          id: "keep.client.present",
          status: "fail",
          repair: {
            applicability: "person",
            action: endsInClientFile,
          },
        },
        {
          id: "keep.account.signed-in",
          status: "unknown",
          cause: "waiting on: keep.client.present",
        },
        {
          id: "keep.folder.ready",
          status: "unknown",
          cause: "waiting on: keep.account.signed-in",
        },
      ],
    });
    expect(
      gog.calls.some(
        ({ args }) => args.includes("--check") || args.includes("drive"),
      ),
    ).toBe(false);
  });

  test("a sign-in younger than a Testing client's 7 days warns on keep.client.present with its deadline, and the dependent checks still run", async () => {
    const { report } = await reportOf({ signIns: "auth-list-new-sign-in" });
    expect(report).toMatchObject({
      status: "warn",
      checks: [
        {
          id: "keep.client.present",
          status: "warn",
          cause: containing("2026-12-25T09:00:00Z"),
          repair: {
            applicability: "person",
            action: containing("before 2026-12-25T09:00:00Z"),
          },
        },
        { id: "keep.account.signed-in", status: "pass" },
        { id: "keep.folder.ready", status: "pass" },
      ],
    });
    expect(await exitOf({ signIns: "auth-list-new-sign-in" })).toMatchObject({
      exitCode: 0,
    });
  });

  test("gog not on PATH fails keep.client.present with a person repair, and the network checks wait", async () => {
    const { report } = await reportOf({}, { gog: null });
    expect(report.checks).toMatchObject([
      {
        id: "keep.client.present",
        status: "fail",
        cause: containing("gog is not on PATH"),
        repair: { applicability: "person", action: endsInSetup },
      },
      { status: "unknown", cause: "waiting on: keep.client.present" },
      { status: "unknown", cause: "waiting on: keep.account.signed-in" },
    ]);
  });

  test("an unset keep-account or keep-folder Setting fails its check with a setup repair naming the Setting key, without calling gog for it", async () => {
    const unset = {
      ok: false,
      cause: "made-up: not set",
      repair: "made-up",
    } as const;
    const noAccount = await reportOf({}, { account: unset });
    expect(noAccount.report.checks[1]).toMatchObject({
      id: "keep.account.signed-in",
      status: "fail",
      repair: {
        applicability: "setup",
        action: containing("keep-account"),
      },
    });
    expect(
      noAccount.gog.calls.some(({ args }) => args.includes("--check")),
    ).toBe(false);
    const noFolder = await reportOf({}, { folder: unset });
    expect(noFolder.report.checks[2]).toMatchObject({
      id: "keep.folder.ready",
      status: "fail",
      repair: {
        applicability: "setup",
        action: containing("keep-folder"),
      },
    });
    expect(noFolder.gog.calls.some(({ args }) => args.includes("drive"))).toBe(
      false,
    );
  });
});

const everyScript: readonly Script[] = [
  {},
  { client: "auth-status-no-client" },
  { signIns: "auth-list-new-sign-in" },
  { account: "auth-list-check-other-account" },
  { account: "auth-list-check-expired" },
  { account: "auth-list-check-offline" },
  { account: "timeout" },
  { folder: "drive-get-folder-read-only" },
  { folder: "drive-get-missing" },
  { folder: "drive-get-rate-limited" },
  { folder: "drive-get-denied" },
  { folder: "drive-get-offline" },
  { folder: "timeout" },
];

describe("what the Keep checks never do", () => {
  test("no cause or repair names a Setting value; repairs name the keep-account and keep-folder Setting keys", async () => {
    const reports = await Promise.all(
      everyScript.map(async (script) => (await reportOf(script)).report),
    );
    const said = JSON.stringify(
      reports.flatMap((report) =>
        report.checks.map(({ cause, repair }) => ({ cause, repair })),
      ),
    );
    expect(
      [keepAccount, keepFolder, "other@example.com"].filter((value) =>
        said.includes(value),
      ),
    ).toEqual([]);
    expect(said).toContain("keep-account Setting");
    expect(said).toContain("keep-folder Setting");
  });

  test("every gog call is a read that cannot prompt: auth status, auth list or drive get, each with --no-input", async () => {
    const calls = (
      await Promise.all(
        everyScript.map(async (script) => (await reportOf(script)).gog.calls),
      )
    ).flat();
    const values = new Set([keepAccount, keepFolder]);
    const commands = new Set(
      calls.map(({ args }) =>
        args
          .filter(
            (arg, at) =>
              !arg.startsWith("-") &&
              !values.has(arg) &&
              !["--fields", "--timeout"].includes(args[at - 1] ?? ""),
          )
          .join(" "),
      ),
    );
    expect({
      commands: [...commands].sort(),
      prompting: calls.filter(({ args }) => !args.includes("--no-input")),
    }).toEqual({
      commands: ["auth list", "auth status", "drive get"],
      prompting: [],
    });
  });

  test("each network check gives gog its own time limit, settable per run", async () => {
    const { gog } = await reportOf({}, { timeoutMilliseconds: 1234 });
    const network = gog.calls.filter(
      ({ args }) => args.includes("--check") || args.includes("drive"),
    );
    expect(
      network.map(({ timeoutMilliseconds }) => timeoutMilliseconds),
    ).toEqual([1234, 1234]);
    expect(network[0]?.args).toContain("1234ms");
  });
});

describe("the Keep Port owns the check IDs", () => {
  test("a fake Keep Adapter supplies its own checks for the same IDs and requirements as the drive Keep Adapter", async () => {
    const shape = (checks: ReturnType<typeof checksOver>) =>
      checks.map(({ id, requires }) => ({ id, requires }));
    expect(shape(new FakeKeep().checks())).toEqual(
      shape(checksOver(new HandMadeGog())),
    );
    const studio = skeleton({
      checks: () =>
        new FakeKeep().checks({
          "keep.folder.ready": {
            status: "fail",
            cause: "made-up read-only folder",
            repair: { applicability: "person", action: "Ask for edit access" },
          },
        }),
    });
    expect(await studio.run(["doctor"])).toMatchObject({
      exitCode: 3,
      data: {
        checks: [
          { id: "keep.client.present", port: "keep", status: "pass" },
          { id: "keep.account.signed-in", port: "keep", status: "pass" },
          { id: "keep.folder.ready", port: "keep", status: "fail" },
        ],
      },
    });
  });
});
