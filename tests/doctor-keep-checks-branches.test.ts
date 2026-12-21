import { describe, expect, test } from "bun:test";
import { runChecks } from "../src/doctor/rules.ts";
import { driveKeepChecks } from "../src/drive/keep-checks.ts";
import {
  HandMadeGog,
  keepAccount,
  keepFolder,
} from "./support/fakes/keep-checks-gog.ts";
import {
  checksOver,
  containing,
  endsInSetup,
  now,
  reportOf,
  waitRepair,
} from "./support/keep-checks-reports.ts";

describe("the Keep checks' remaining branches", () => {
  test.each([
    [
      "a sign-in with no created_at",
      { signIns: "auth-list-no-created-at" },
      0,
      "created_at",
    ],
    [
      "auth status output that is not JSON",
      { client: "auth-status-not-json" },
      0,
      "not JSON",
    ],
    [
      "gog not starting for the client check",
      { client: "not-started" },
      0,
      "did not start",
    ],
    [
      "a sign-in list whose accounts is not a list",
      { account: "auth-list-check-accounts-not-a-list" },
      1,
      "cannot read",
    ],
    [
      "gog not starting for the sign-in check",
      { account: "not-started" },
      1,
      "did not start",
    ],
    [
      "keep-folder capabilities that are not a boolean",
      { folder: "drive-get-capabilities-unreadable" },
      2,
      "cannot read",
    ],
    [
      "gog not starting for the folder check",
      { folder: "not-started" },
      2,
      "did not start",
    ],
  ] as const)(
    "%s gives unknown with a wait repair, never pass or fail",
    async (_label, script, at, named) => {
      const { report } = await reportOf(script);
      expect(report.checks[at]).toMatchObject({
        status: "unknown",
        cause: containing(named),
        repair: waitRepair,
      });
    },
  );

  test.each([
    [
      "a Drive item that is not a folder",
      "drive-get-not-folder",
      "not a folder",
    ],
    ["gog signed out of Drive", "drive-get-signed-out", "not signed in"],
  ] as const)(
    "%s fails keep.folder.ready with a person repair",
    async (_label, folder, named) => {
      const { report } = await reportOf({ folder });
      expect(report.checks[2]).toMatchObject({
        id: "keep.folder.ready",
        status: "fail",
        cause: containing(named),
        repair: { applicability: "person", action: endsInSetup },
      });
    },
  );

  test("a Setting value is masked in gog's text whatever its case", async () => {
    const gog = new HandMadeGog({ folder: "drive-get-signed-out" });
    const shouted = keepAccount.toUpperCase();
    const report = await runChecks(
      driveKeepChecks({
        account: { ok: true, value: shouted },
        folder: { ok: true, value: keepFolder },
        gog: (args, limit) =>
          gog.gog(
            args.map((arg) => (arg === shouted ? keepAccount : arg)),
            limit,
          ),
        now: () => now,
        timeoutMilliseconds: 10_000,
      }),
      new AbortController().signal,
    );
    const said = JSON.stringify(report.checks).toLowerCase();
    expect({
      folder: report.checks[2]?.status,
      named: said.includes(keepAccount),
    }).toEqual({ folder: "fail", named: false });
  });

  test("no Keep check starts gog once the run's signal has aborted", async () => {
    const gog = new HandMadeGog();
    const stopped = new AbortController();
    stopped.abort();
    const reports = await Promise.all(
      checksOver(gog).map((check) => check.look(stopped.signal)),
    );
    expect({
      statuses: reports.map(({ status }) => status),
      calls: gog.calls,
    }).toEqual({ statuses: ["unknown", "unknown", "unknown"], calls: [] });
  });
});
