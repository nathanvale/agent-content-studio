import { describe, expect, test } from "bun:test";
import { runChecks } from "../src/doctor/rules.ts";
import type { Fix } from "../src/doctor/rules.ts";
import { studioSignInChecks } from "../src/studio/sign-in-checks.ts";
import { FakeStudio } from "./support/fakes/studio.ts";
import {
  HandMadeStudioCheck,
  studioAccount,
  studioSignInOutput,
} from "./support/fakes/studio-checks.ts";
import type { SignInOutput } from "./support/fakes/studio-checks.ts";
import { programExitOf } from "./support/fakes/program-text.ts";
import { skeleton } from "./support/skeleton.ts";
import { notInstalled } from "./support/program-ready.ts";

type Tools = Parameters<typeof studioSignInChecks>[0];

const containing = (text: string): unknown => expect.stringContaining(text);
const endsInDoctor: unknown = expect.stringMatching(
  / agent-content-studio doctor$/,
);
const signInRepair = {
  applicability: "setup",
  action:
    "Run agent-content-studio setup, which opens a browser on this Mac for the person to sign in to NotebookLM as the studio-account Setting's account. On a wrong account nlm opens a second browser and saves whichever account signs in there over that profile's saved sign-in",
};
const madeUpFix: Fix = {
  program: "made-up sign-in",
  person: true,
  run: () => Promise.reject(new Error("Doctor starts no sign-in.")),
};
const waitRepair = { applicability: "wait", action: endsInDoctor };

function checksOver(nlm: HandMadeStudioCheck, tools: Partial<Tools> = {}) {
  return studioSignInChecks({
    account: { ok: true, value: studioAccount },
    nlm: nlm.nlm,
    timeoutMilliseconds: 10_000,
    signIn: { kind: "here", fix: madeUpFix },
    ...tools,
  });
}

async function reportOf(output: SignInOutput, tools: Partial<Tools> = {}) {
  const nlm = new HandMadeStudioCheck(output);
  const report = await runChecks(
    checksOver(nlm, tools),
    new AbortController().signal,
  );
  return { nlm, report };
}

async function exitOf(output: SignInOutput) {
  const result = await skeleton({
    checks: () => checksOver(new HandMadeStudioCheck(output)),
  }).run(["doctor", "--verbose"]);
  return { exitCode: result.exitCode, message: result.message };
}

describe("the Studio Adapter's studio.signed-in check, driven by hand-made nlm fixtures", () => {
  test("a signed-in nlm passes studio.signed-in on the studio Port, and doctor exits 0", async () => {
    const { report } = await reportOf("signed-in");
    const seen: unknown = report;
    expect(seen).toEqual({
      status: "pass",
      checks: [
        {
          id: "studio.signed-in",
          port: "studio",
          status: "pass",
          cause:
            "NotebookLM accepts the saved sign-in of nlm's default NotebookLM profile, which nlm saved for the studio-account Setting's account. The check writes nothing of its own; nlm rewrites only its own saved sign-in cache while checking, and nothing changes in NotebookLM.",
          repair: null,
        },
      ],
    });
    expect(await exitOf("signed-in")).toMatchObject({ exitCode: 0 });
  });

  test("an expired sign-in fails studio.signed-in with a setup repair that signs in to NotebookLM, and doctor exits 3", async () => {
    const { report } = await reportOf("expired");
    expect(report).toMatchObject({
      status: "fail",
      checks: [
        {
          id: "studio.signed-in",
          status: "fail",
          cause: containing("expired"),
          repair: signInRepair,
        },
      ],
    });
    expect(await exitOf("expired")).toMatchObject({ exitCode: 3 });
  });

  test.each([
    ["the signed-out page Google served", "rejected-session"],
    ["a redirect to Google's sign-in page", "redirected-session"],
  ] as const)(
    "a session refused with %s fails studio.signed-in as expired with the setup repair, though nlm calls it unverified, and doctor exits 3",
    async (_label, output) => {
      const { report } = await reportOf(output);
      expect(report.checks[0]).toMatchObject({
        id: "studio.signed-in",
        status: "fail",
        cause: containing("expired"),
        repair: signInRepair,
      });
      expect(await exitOf(output)).toMatchObject({ exitCode: 3 });
    },
  );

  test.each([
    ["no saved sign-in", "signed-out"],
    ["no NotebookLM profile", "no-profile"],
  ] as const)(
    "%s fails studio.signed-in with the same setup repair",
    async (_label, output) => {
      const { report } = await reportOf(output);
      expect(report.checks[0]).toMatchObject({
        id: "studio.signed-in",
        status: "fail",
        cause: containing("no saved NotebookLM sign-in"),
        repair: signInRepair,
      });
    },
  );

  test("a sign-in check that runs past its time limit gives unknown with a wait repair, and doctor exits 75", async () => {
    const { report } = await reportOf("timeout");
    expect(report.checks[0]).toMatchObject({
      id: "studio.signed-in",
      status: "unknown",
      cause: containing("10-second time limit"),
      repair: waitRepair,
    });
    const ran = await exitOf("timeout");
    expect(ran.exitCode, ran.message).toBe(75);
    expect(ran.message).toContain("studio.signed-in unknown");
  });

  test("nlm that cannot verify the sign-in gives unknown with a wait repair, never fail, and doctor exits 75", async () => {
    const { report } = await reportOf("offline");
    expect(report.checks[0]).toMatchObject({
      id: "studio.signed-in",
      status: "unknown",
      cause:
        "nlm could not verify the saved sign-in with NotebookLM: this Mac may be offline, or NotebookLM gave no clear answer.",
      repair: waitRepair,
    });
    expect(await exitOf("offline")).toMatchObject({ exitCode: 75 });
  });

  test("nlm that fails without a sign-in answer gives unknown naming only its exit code", async () => {
    const { report } = await reportOf("crashed");
    expect(report.checks[0]).toMatchObject({
      id: "studio.signed-in",
      status: "unknown",
      cause: "nlm login --check exited 1 without a sign-in answer.",
      repair: { applicability: "wait" },
    });
  });

  test("nlm not on PATH fails studio.signed-in with a person repair to install it", async () => {
    const { report } = await reportOf("signed-in", { nlm: notInstalled });
    expect(report.checks[0]).toMatchObject({
      id: "studio.signed-in",
      status: "fail",
      cause: containing("nlm is not on PATH"),
      repair: {
        applicability: "person",
        action: containing("then run setup again: agent-content-studio setup"),
      },
    });
  });
});

const everyOutput: readonly SignInOutput[] = [
  "signed-in",
  "no-account-line",
  "next-line-account",
  "folded-account",
  "coloured-account",
  "expired",
  "rejected-session",
  "redirected-session",
  "signed-out",
  "no-profile",
  "offline",
  "crashed",
  "timeout",
];

describe("what studio.signed-in never does", () => {
  test("no cause or repair names the account or NotebookLM profile that nlm prints", async () => {
    const reports = await Promise.all(
      everyOutput.map(async (output) => (await reportOf(output)).report),
    );
    const said = JSON.stringify(
      reports.flatMap((report) =>
        report.checks.map(({ cause, repair }) => ({ cause, repair })),
      ),
    );
    expect(
      [studioAccount, "Profile: default", "found: default", "Traceback"].filter(
        (value) => said.includes(value),
      ),
    ).toEqual([]);
  });

  test("the only nlm call is login --check with its own time limit: no sign-in, no browser and no cookie import", async () => {
    const calls = (
      await Promise.all(
        everyOutput.map(async (output) => (await reportOf(output)).nlm.calls),
      )
    ).flat();
    expect(new Set(calls.map(({ args }) => args.join(" ")))).toEqual(
      new Set(["login --check"]),
    );
    const { nlm } = await reportOf("signed-in", { timeoutMilliseconds: 1234 });
    expect(nlm.calls).toEqual([
      { args: ["login", "--check"], timeoutMilliseconds: 1234 },
    ]);
  });
});

describe("studio.signed-in reads nlm's exit code before its text", () => {
  test.each([
    ["the signed-in text with exit 1", "signed-in", 1],
    ["the expired text with exit 0", "expired", 0],
  ] as const)(
    "%s is not a sign-in answer, so it gives unknown, never pass or fail",
    async (_label, output, exitCode) => {
      const said = studioSignInOutput(output);
      const report = await runChecks(
        studioSignInChecks({
          account: { ok: true, value: studioAccount },
          nlm: () => Promise.resolve(programExitOf({ ...said, exitCode })),
          timeoutMilliseconds: 10_000,
          signIn: { kind: "here", fix: madeUpFix },
        }),
        new AbortController().signal,
      );
      expect(report.checks[0]).toMatchObject({
        id: "studio.signed-in",
        status: "unknown",
        cause: `nlm login --check exited ${String(exitCode)} without a sign-in answer.`,
      });
    },
  );
});

describe("studio.signed-in and its run's signal", () => {
  test("a look whose signal has already aborted starts no nlm and gives unknown with a wait repair", async () => {
    const nlm = new HandMadeStudioCheck("signed-in");
    const stopped = new AbortController();
    stopped.abort();
    const [check] = checksOver(nlm);
    if (check === undefined) throw new Error("No studio.signed-in check.");
    expect(await check.look(stopped.signal)).toMatchObject({
      status: "unknown",
      repair: { applicability: "wait" },
    });
    expect(nlm.calls).toEqual([]);
  });
});

describe("the Studio Port owns the check ID", () => {
  test("a fake Studio Adapter supplies its own studio.signed-in check with the same ID and requirements", async () => {
    const shape = (checks: ReturnType<typeof checksOver>) =>
      checks.map(({ id, requires }) => ({ id, requires }));
    expect(shape(new FakeStudio().checks())).toEqual(
      shape(checksOver(new HandMadeStudioCheck())),
    );
    const studio = skeleton({
      checks: () =>
        new FakeStudio().checks({
          status: "fail",
          cause: "made-up expired session",
          repair: { applicability: "person", action: "Sign in again" },
        }),
    });
    expect(await studio.run(["doctor"])).toMatchObject({
      exitCode: 3,
      data: {
        checks: [{ id: "studio.signed-in", port: "studio", status: "fail" }],
      },
    });
  });
});
