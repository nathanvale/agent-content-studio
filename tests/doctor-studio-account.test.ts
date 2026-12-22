import { describe, expect, test } from "bun:test";
import { runChecks } from "../src/doctor/rules.ts";
import { studioSignInChecks } from "../src/studio/sign-in-checks.ts";
import {
  HandMadeStudioCheck,
  colouredAccount,
  foldedAccount,
  nextLineAccount,
  otherAccount,
  studioAccount,
  studioSignInOutput,
} from "./support/fakes/studio-checks.ts";
import type { SignInOutput } from "./support/fakes/studio-checks.ts";
import { programExitOf } from "./support/fakes/program-text.ts";

type Tools = Parameters<typeof studioSignInChecks>[0];

async function entryFrom(nlm: Tools["nlm"], account: string) {
  const report = await runChecks(
    studioSignInChecks({
      account: { ok: true, value: account },
      nlm,
      timeoutMilliseconds: 10_000,
      signIn: { kind: "elsewhere", cause: "made-up" },
    }),
    new AbortController().signal,
  );
  return report.checks[0];
}

const entryOf = (output: SignInOutput, account: string) =>
  entryFrom(new HandMadeStudioCheck(output).nlm, account);

const differentAccount = {
  id: "studio.signed-in",
  port: "studio",
  status: "fail",
  cause:
    "NotebookLM accepts the saved sign-in of nlm's default NotebookLM profile, but nlm saved it for a different account, not the studio-account Setting's account. On a wrong account nlm opens a second browser and saves whichever account signs in there over that profile's saved sign-in.",
  repair: {
    applicability: "person",
    action:
      "Sign nlm in as the studio-account Setting's account under a profile of its own, which leaves the saved sign-in alone: run nlm login --profile <a new profile name>, then nlm login switch <that name>. If a profile already holds that account, run nlm login switch <its name>. Or change the studio-account Setting. Then run setup again: agent-content-studio setup",
  },
} as const;

const noAccount = {
  id: "studio.signed-in",
  port: "studio",
  status: "unknown",
  cause:
    "NotebookLM accepts the saved sign-in of nlm's default NotebookLM profile, but nlm printed no account the Studio Port can read, so it cannot tell whether that is the studio-account Setting's account. Run nlm login --force to sign nlm in again so that it can save the account; that replaces the saved sign-in of that profile.",
  repair: {
    applicability: "wait",
    action: "Fix what the cause names, then run agent-content-studio doctor",
  },
} as const;

describe("studio.signed-in compares the account nlm prints with the studio-account Setting", () => {
  test.each([
    ["the same address", "signed-in", studioAccount],
    [
      "the same address in other letter case",
      "signed-in",
      "Studio@Example.COM",
    ],
    [
      "a long address that Rich moves to the next line",
      "next-line-account",
      nextLineAccount,
    ],
    [
      "a longer address that Rich folds over two lines",
      "folded-account",
      foldedAccount,
    ],
    [
      "an address that Rich colours under FORCE_COLOR",
      "coloured-account",
      colouredAccount,
    ],
  ] as const)("%s passes", async (_label, output, account) => {
    expect(await entryOf(output, account)).toMatchObject({
      id: "studio.signed-in",
      status: "pass",
      repair: null,
    });
  });

  test.each([
    ["another address", "signed-in", otherAccount],
    [
      "an address that only starts like nlm's",
      "signed-in",
      `${studioAccount}.au`,
    ],
    ["an address that nlm's only ends with", "signed-in", "o@example.com"],
    [
      "the last line alone of a folded address",
      "folded-account",
      "ount@example.com",
    ],
    [
      "another address beside a coloured one",
      "coloured-account",
      studioAccount,
    ],
  ] as const)(
    "%s fails with a person repair that names neither address",
    async (_label, output, account) => {
      expect(await entryOf(output, account)).toEqual(differentAccount);
    },
  );

  test("no Account line is unknown, never pass", async () => {
    expect(await entryOf("no-account-line", studioAccount)).toEqual(noAccount);
  });

  test.each([
    ["an Account line with no address", "  Account: \n"],
    ["an Account line that is not an address", "  Account: studio\n"],
    [
      "an Account line that holds more than the address",
      `  Account: ${studioAccount} (made-up note)\n`,
    ],
    [
      "words after a blank line under an empty Account line",
      `  Account: \n\n${studioAccount}\n`,
    ],
  ])("%s is unknown, never pass", async (_label, line) => {
    const output = studioSignInOutput("no-account-line");
    const entry = await entryFrom(
      () =>
        Promise.resolve(
          programExitOf({ ...output, stdout: `${output.stdout}${line}` }),
        ),
      studioAccount,
    );
    expect(entry).toEqual(noAccount);
  });
});
