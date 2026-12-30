import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { studioSignInFor } from "../src/commands/studio-wiring.ts";
import type { ProgramRun } from "../src/doctor/rules.ts";
import type { SignInState } from "../src/studio/rules.ts";
import { studioSignIn } from "../src/studio/sign-in-answer.ts";
import { signInContract } from "./support/contracts/other-ports.ts";
import {
  HandMadeStudioCheck,
  otherAccount,
  studioAccount,
  studioSignInOutput,
} from "./support/fakes/studio-checks.ts";
import type { SignInOutput } from "./support/fakes/studio-checks.ts";
import { fakeNlm } from "./support/fakes/studio-nlm.ts";
import { foundAt, notInstalled } from "./support/program-ready.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

setDefaultTimeout(30_000);

type Question = Parameters<typeof studioSignIn>[0];

function portOver(output: SignInOutput, question: Partial<Question> = {}) {
  return studioSignIn({
    account: { ok: true, value: studioAccount },
    nlm: new HandMadeStudioCheck(output).nlm,
    timeoutMilliseconds: 10_000,
    ...question,
  });
}

function causeOf(port: ReturnType<typeof portOver>): Promise<string> {
  return port.check().then(
    ({ kind }) => `answered ${kind}`,
    (error: unknown) => String(error),
  );
}

describe.each(["signed-in", "rejected-session"] as const)(
  "over the recorded nlm 0.20.3 %s output",
  (output) => {
    signInContract("notebooklm", () => portOver(output));
  },
);

describe("the notebooklm Sign-in Adapter reads nlm login --check", () => {
  test("the recorded signed-in output is a signed-in Account", async () => {
    expect(await portOver("signed-in").check()).toEqual({
      kind: "signed-in",
      account: studioAccount,
    });
  });

  test.each([
    ["rejected-session", "expired"],
    ["redirected-session", "expired"],
    ["expired", "expired"],
    ["signed-out", "signed-out"],
    ["no-profile", "signed-out"],
  ] as const)("the %s output is %s", async (output, kind) => {
    expect(await portOver(output).check()).toEqual({ kind });
  });

  test.each([
    ["offline", "this Mac may be offline"],
    ["timeout", "10-second time limit"],
    ["crashed", "exited 1 without a sign-in answer"],
    ["no-account-line", "nlm printed no account"],
  ] as const)(
    "the %s output proves neither, so the check throws its cause and what to do",
    async (output, cause) => {
      const said = await causeOf(portOver(output));
      expect(said).toContain(cause);
      expect(said).toContain("then run agent-content-studio");
    },
  );

  test("an Account other than the studio-account Setting's is never signed in, and neither address is said", async () => {
    const said = await causeOf(
      portOver("signed-in", { account: { ok: true, value: otherAccount } }),
    );
    expect(said).toContain("a different account");
    expect(said).not.toContain(studioAccount);
    expect(said).not.toContain(otherAccount);
  });

  test("nlm that is not installed throws the repair that installs it", async () => {
    expect(
      await causeOf(portOver("signed-in", { nlm: notInstalled })),
    ).toContain("Install nlm");
  });
});

function stateWith(settings: object): string {
  const state = join(testFolder("notebooklm-sign-in-"), "state");
  mkdirSync(state);
  writeFileSync(join(state, "settings.json"), JSON.stringify(settings));
  return state;
}

function studioOver(output: SignInOutput, settings: object) {
  const nlm = fakeNlm({ check: output });
  const adapter = studioSignInFor(
    stateWith(settings),
    foundAt(nlm.nlm),
    { timeoutMilliseconds: 10_000 },
    {},
  );
  return { nlm, studio: skeleton({ signInAdapter: adapter }) };
}

const signedIn = { "studio-account": studioAccount };

describe("artifact make and promote over the notebooklm Sign-in Adapter", () => {
  test("a signed-in Account makes a Preview and its final, asking nlm only login --check each time", async () => {
    const { nlm, studio } = studioOver("signed-in", signedIn);
    const made = await studio.run([
      "artifact",
      "make",
      "--source",
      studio.note,
    ]);
    expect(made, made.message).toMatchObject({ exitCode: 0 });
    const promoted = await studio.run([
      "artifact",
      "promote",
      "art-run-test-1",
    ]);
    expect(promoted, promoted.message).toMatchObject({ exitCode: 0 });
    expect(nlm.calls()).toEqual(["login --check", "login --check"]);
  });

  test("an expired sign-in is refused with the sign-in repair before any Job starts", async () => {
    const { studio } = studioOver("rejected-session", signedIn);
    const refused = await studio.run([
      "artifact",
      "make",
      "--source",
      studio.note,
    ]);
    expect(refused).toMatchObject({
      exitCode: 3,
      causeCode: "DOMAIN_SIGN_IN_NEEDED",
      message:
        "The Studio Account's sign-in expired. Run agent-content-studio setup at this Mac's own screen, or through screen sharing, to sign in to the Studio again, then run this command again.",
      repairAction:
        "Run agent-content-studio setup at this Mac's own screen, or through screen sharing, to sign in to the Studio Account again, then run this command again.",
    });
    expect(await studio.fakes.studio.activeJobs()).toEqual([]);
  });

  test("a missing sign-in is refused with the repair that signs in", async () => {
    const { studio } = studioOver("signed-out", signedIn);
    const refused = await studio.run([
      "artifact",
      "make",
      "--source",
      studio.note,
    ]);
    expect(refused).toMatchObject({
      causeCode: "DOMAIN_SIGN_IN_NEEDED",
      message:
        "No Studio Account is signed in. Run agent-content-studio setup at this Mac's own screen, or through screen sharing, to sign in to the Studio, then run this command again.",
    });
  });

  test("a sign-in that expires after the Preview stops promote before a second Job", async () => {
    const answers: SignInState[] = [
      { kind: "signed-in", account: studioAccount },
      { kind: "expired" },
    ];
    const studio = skeleton({
      signInAdapter: {
        kind: "per-run",
        module: "notebooklm",
        make: () => ({
          check: () => Promise.resolve(answers.shift() ?? { kind: "expired" }),
        }),
      },
    });
    const made = await studio.run([
      "artifact",
      "make",
      "--source",
      studio.note,
    ]);
    expect(made, made.message).toMatchObject({ exitCode: 0 });
    expect(
      await studio.run(["artifact", "promote", "art-run-test-1"]),
    ).toMatchObject({ exitCode: 3, causeCode: "DOMAIN_SIGN_IN_NEEDED" });
    expect(await studio.fakes.studio.activeJobs()).toEqual([]);
  });

  test("nlm is asked with its hidden browser sign-in turned off and a 10-second limit", async () => {
    const requests: Parameters<ProgramRun>[0][] = [];
    const adapter = studioSignInFor(
      stateWith(signedIn),
      foundAt("/made-up/nlm"),
      undefined,
      { NOTEBOOKLM_DISABLE_HEADLESS_REFRESH: "0" },
    );
    if (adapter.kind !== "per-run") throw new Error("Not a per-run Adapter.");
    const answer = await adapter
      .make((request) => {
        requests.push(request);
        return Promise.resolve({
          kind: "ran",
          ...studioSignInOutput("signed-in"),
          exitCode: 0,
          terminationConfirmed: true,
          outputTruncated: false,
        });
      })
      .check();
    expect(answer).toMatchObject({ kind: "signed-in" });
    expect(requests).toMatchObject([
      {
        args: ["login", "--check"],
        environment: { NOTEBOOKLM_DISABLE_HEADLESS_REFRESH: "1" },
        timeoutMilliseconds: 10_000,
      },
    ]);
  });

  test("being offline is not called an expired sign-in, and no Job starts", async () => {
    const { studio } = studioOver("offline", signedIn);
    const refused = await studio.run([
      "artifact",
      "make",
      "--source",
      studio.note,
    ]);
    expect(refused).toMatchObject({ causeCode: "DOMAIN_STEP_FAILED" });
    expect(refused.message).toContain("this Mac may be offline");
    expect(refused.message).not.toContain("expired");
    expect(await studio.fakes.studio.activeJobs()).toEqual([]);
  });

  test("without the studio-account Setting nlm never starts, and the refusal says how to set it", async () => {
    const { nlm, studio } = studioOver("signed-in", {});
    const refused = await studio.run([
      "artifact",
      "make",
      "--source",
      studio.note,
    ]);
    expect(refused).toMatchObject({ causeCode: "DOMAIN_STEP_FAILED" });
    expect(refused.message).toContain(
      "Run agent-content-studio setup --studio-account",
    );
    expect(nlm.calls()).toEqual([""]);
  });
});
