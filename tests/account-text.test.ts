import { describe, expect, test } from "bun:test";
import type { ProgramResult } from "agent-cli-kernel";
import { programEnding } from "../src/commands/program-start.ts";
import { DriveKeep } from "../src/drive/keep.ts";
import { runChecks } from "../src/doctor/rules.ts";
import {
  removeAccounts,
  removeKeepAccount,
} from "../src/shared/account-text.ts";
import { FakeCheckout } from "./support/fakes/checkout.ts";
import { localChecks } from "../src/doctor/local.ts";
import { HandMadeGog, keepAccount } from "./support/fakes/keep-checks-gog.ts";
import { ranKeepFix } from "./support/keep-fix.ts";
import { checksOver } from "./support/keep-checks-reports.ts";

const other = "someone.else+work@mail.example.com";
const said = `token for ${other} and ${keepAccount} was refused`;
const read = { ok: true, value: keepAccount } as const;

function expectNoAccount(text: string) {
  expect(text).toContain("was refused");
  expect(text).not.toContain("example.com");
}

describe("no account address in a program's words reaches Doctor, Setup or promote", () => {
  test.each([
    [`<${other}> and "${keepAccount}"`, `<<an account>> and "<an account>"`],
    ["login_hint=keep%40example.com&x=1", "login_hint=<an account>&x=1"],
    ["KEEP@EXAMPLE.COM.", "<an account>."],
    ["made-up@xn--bcher-kva.example.com", "<an account>"],
    ["made-up@bücher.example.com", "<an account>"],
    ["o'made-up@example.com said no", "<an account> said no"],
    ["account='keep@example.com'", "account='<an account>'"],
    [
      "gog@0.48.1, @scope/pack@1.2.3 and user@host stay",
      "gog@0.48.1, @scope/pack@1.2.3 and user@host stay",
    ],
  ])("%s", (text, shown) => {
    expect(removeAccounts(text)).toBe(shown);
  });

  test.each([
    ["keep@example.com, KEEP@example.com.", "<keep-account>, <keep-account>."],
    ["login='keep@example.com'", "login='<keep-account>'"],
    ["upkeep@example.com", "<an account>"],
    ["o'keep@example.com", "<an account>"],
    ["keep@example.com.au", "<an account>"],
    ["keep@example.community", "<an account>"],
  ])("with keep@example.com as the keep-account, %s", (text, shown) => {
    expect(removeKeepAccount(text, keepAccount)).toBe(shown);
  });

  test("Doctor masks a longer address whole too", async () => {
    const gog = new HandMadeGog();
    const report = await runChecks(
      checksOver(gog, {
        gog: (args, limit) =>
          args.includes("drive")
            ? Promise.resolve({
                kind: "exited",
                exitCode: 1,
                stdout: "",
                stderr: `up${keepAccount} is not ${keepAccount}`,
              })
            : gog.gog(args, limit),
      }),
      new AbortController().signal,
    );
    expect(JSON.stringify(report)).toContain(
      "<an account> is not <keep-account>",
    );
  });

  test.each([
    ["one word", "x"],
    ["words joined by apostrophes", "x'"],
  ])("a megabyte of %s is read in one pass", (_label, part) => {
    const long = part.repeat(1_048_576 / part.length);
    const started = performance.now();
    expect(removeAccounts(`${long} ${other}`)).toBe(`${long} <an account>`);
    expect(performance.now() - started).toBeLessThan(5000);
  });

  test("the Keep checks: a failed listing, a refused sign-in and a folder answer", async () => {
    const gog = new HandMadeGog();
    const report = await runChecks(
      checksOver(gog, {
        gog: (args, limit) =>
          args.includes("status")
            ? gog.gog(args, limit)
            : Promise.resolve({
                kind: "exited",
                exitCode: 1,
                stdout: "",
                stderr: said,
              }),
      }),
      new AbortController().signal,
    );
    const text = JSON.stringify(report);
    expectNoAccount(text);
  });

  test("promote's Keep refusal", async () => {
    const keep = new DriveKeep({
      folder: "made-up-keep-folder-01",
      account: read,
      gog: () =>
        Promise.resolve({
          kind: "exited",
          exitCode: 4,
          stdout: "",
          stderr: said,
        }),
      write: () => Promise.reject(new Error("no write")),
      stage: () => Promise.reject(new Error("no stage")),
    });
    expectNoAccount(JSON.stringify(await keep.ready()));
  });

  test("a program that did not start", () => {
    const ran: ProgramResult = {
      kind: "not-started",
      program: "gog",
      code: "EACCES",
      message: said,
    };
    expectNoAccount(JSON.stringify(programEnding("gog", ran)));
  });

  test("a mise listing that failed", async () => {
    const checks = localChecks(
      new FakeCheckout({
        tools: { kind: "listed", exitCode: 1, stdout: "", stderr: said },
      }),
    );
    const report = await runChecks(checks, new AbortController().signal);
    expectNoAccount(JSON.stringify(report));
  });

  test("a Fix keeps the sign-in address whole, because the person has to open it", async () => {
    const address = `https://accounts.google.com/o/oauth2/auth?login_hint=${encodeURIComponent(keepAccount)}`;
    const { ending } = await ranKeepFix(
      "keep.account.signed-in",
      [
        {
          kind: "exited",
          exitCode: 0,
          stdout: JSON.stringify({ auth_url: address }),
          stderr: "",
          truncated: false,
        },
      ],
      { signIn: { ok: false, cause: "made-up cause" } },
    );
    expect(JSON.stringify(ending)).toContain(address);
  });
});

describe("an address that crosses the 200th character of gog's words is masked before they are cut", () => {
  const odd = "keep'made-up@example.com";
  const longWords = (account: string) =>
    ({
      kind: "exited",
      exitCode: 1,
      stdout: "",
      stderr: `${"x".repeat(180)} was refused: ${account}`,
    }) as const;
  const expectNoPart = (text: string) => {
    expectNoAccount(text);
    expect(text).not.toContain("keep'");
    expect(text).not.toContain("made-up@");
    expect(text).not.toContain("keep@");
  };

  test("in Setup", async () => {
    const { ending } = await ranKeepFix(
      "keep.folder.ready",
      [{ ...longWords(odd), truncated: false }],
      { account: { ok: true, value: odd } },
    );
    expectNoPart(JSON.stringify(ending));
  });

  test("in promote", async () => {
    const keep = new DriveKeep({
      folder: "made-up-keep-folder-01",
      account: { ok: true, value: odd },
      gog: () => Promise.resolve(longWords(odd)),
      write: () => Promise.reject(new Error("no write")),
      stage: () => Promise.reject(new Error("no stage")),
    });
    expectNoPart(JSON.stringify(await keep.ready()));
  });

  test("in Doctor", async () => {
    const gog = new HandMadeGog();
    const report = await runChecks(
      checksOver(gog, {
        gog: (args, limit) =>
          args.includes("drive")
            ? Promise.resolve(longWords(keepAccount))
            : gog.gog(args, limit),
      }),
      new AbortController().signal,
    );
    expectNoPart(JSON.stringify(report));
  });
});
