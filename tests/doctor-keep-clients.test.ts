import { describe, expect, test } from "bun:test";
import {
  containing,
  endsInSetup,
  reportOf,
  waitRepair,
} from "./support/keep-checks-reports.ts";
import type { Script } from "./support/keep-checks-reports.ts";

async function checkOf(script: Script, at: number) {
  return (await reportOf(script)).report.checks[at];
}

const signIn = (script: Script) => checkOf(script, 1);

describe("one address signed in to gog under two Google clients: the Keep checks judge the sign-in that Drive calls use", () => {
  test("the used client's Drive sign-in passes, although another client's Gmail sign-in for the same address is listed first and is broken", async () => {
    const { report } = await reportOf({
      client: "auth-status-work-client",
      account: "auth-list-check-two-clients",
    });
    expect(report.checks[1]).toMatchObject({
      id: "keep.account.signed-in",
      status: "pass",
    });
    expect(report.checks[2]).toMatchObject({ status: "pass" });
  });

  test("a healthy Drive sign-in under a client gog would not use never passes for a used client that has only Gmail", async () => {
    const { report, gog } = await reportOf({
      account: "auth-list-check-two-clients",
    });
    expect(report.checks[1]).toMatchObject({
      status: "fail",
      cause: containing("has no Drive access"),
      repair: {
        applicability: "person",
        action: containing(
          "To keep that access, run gog auth add <keep-account>",
        ),
      },
    });
    expect(gog.calls.some(({ args }) => args.includes("drive"))).toBe(false);
  });

  test("sign-ins under other clients alone are a setup repair that says why they do not count", async () => {
    expect(
      await signIn({
        client: "auth-status-home-client",
        account: "auth-list-check-two-clients",
      }),
    ).toMatchObject({
      status: "fail",
      cause: containing("only under a Google client that gog does not use"),
      repair: { applicability: "setup", action: endsInSetup },
    });
  });

  test("a sign-in stored without a client is the default client's", async () => {
    expect(
      await signIn({ account: "auth-list-check-unnamed-client" }),
    ).toMatchObject({ status: "pass" });
  });

  test("a service account that gog uses first for the address is the sign-in the check judges", async () => {
    expect(
      await signIn({
        client: "auth-status-service-account",
        account: "auth-list-check-service-account",
      }),
    ).toMatchObject({ status: "pass" });
  });

  test("the 7-day Testing deadline is read from the used client's sign-in only", async () => {
    const signIns = "auth-list-two-clients";
    expect(await checkOf({ signIns }, 0)).toMatchObject({ status: "warn" });
    expect(
      await checkOf({ client: "auth-status-work-client", signIns }, 0),
    ).toMatchObject({ status: "pass" });
  });

  test("auth status without a client name is unknown for both checks that need it", async () => {
    const { report } = await reportOf({ client: "auth-status-no-client-name" });
    expect(report.checks[0]).toMatchObject({
      status: "unknown",
      cause: containing("which Google client"),
      repair: waitRepair,
    });
  });
});

describe("a sign-in Setup would have to replace belongs to the person unless its scopes show only the files this tool makes", () => {
  test.each([
    ["auth-list-check-gmail-only", "has no Drive access"],
    ["auth-list-check-expired-with-gmail", "expired or revoked"],
    ["auth-list-check-expired-full-drive", "expired or revoked"],
    ["auth-list-check-expired-drive-and-more", "expired or revoked"],
    ["auth-list-check-expired-no-scopes", "expired or revoked"],
    ["auth-list-check-expired-no-services", "expired or revoked"],
  ] as const)("%s", async (account, cause) => {
    expect(await signIn({ account })).toMatchObject({
      status: "fail",
      cause: containing(cause),
      repair: {
        applicability: "person",
        action: containing(
          "Signing in again replaces this sign-in and narrows it",
        ),
      },
    });
  });

  test("an expired sign-in for the files this tool makes alone is Setup's to renew", async () => {
    expect(await signIn({ account: "auth-list-check-expired" })).toMatchObject({
      status: "fail",
      repair: { applicability: "setup", action: endsInSetup },
    });
  });
});

describe("a gog answer without a field the checks need gives unknown, never a pass or a Fix", () => {
  test.each([
    [{ client: "auth-status-no-credential-field" }, 0, "whether gog has it"],
    [{ client: "auth-status-no-preferred-field" }, 0, "whether gog has it"],
    [{ account: "auth-list-check-no-valid" }, 1, "whether Google accepts"],
    [{ account: "auth-list-check-no-auth" }, 1, "cannot read"],
    [{ account: "auth-list-check-no-services" }, 1, "recorded no services"],
  ] as const)("%o", async (script, at, cause) => {
    expect(await checkOf(script, at)).toMatchObject({
      status: "unknown",
      cause: containing(cause),
    });
  });
});
