import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { studioSignInChecksFor } from "../src/commands/studio-wiring.ts";
import type { ProgramEnding, StartProgram } from "../src/doctor/rules.ts";
import { studioAccountQuestion } from "../src/settings/rules.ts";
import type { LocalSignIn } from "../src/shared/local-sign-in.ts";
import { studioSignInFix } from "../src/studio/sign-in-fix.ts";
import {
  foldedAccount,
  otherAccount,
  studioAccount,
  studioSignInOutput,
} from "./support/fakes/studio-checks.ts";
import type { StartOutput } from "./support/fakes/studio-checks.ts";
import { fakeNlm } from "./support/fakes/studio-nlm.ts";
import { processLives } from "./support/program-state.ts";
import { skeleton } from "./support/skeleton.ts";
import { foundAt } from "./support/program-ready.ts";

setDefaultTimeout(30_000);

const noScreen: LocalSignIn = {
  ok: false,
  cause: "this run came in over SSH",
};

function mac(
  script: Parameters<typeof fakeNlm>[0],
  options: {
    readonly account?: string;
    readonly signInMilliseconds?: number;
    readonly screen?: LocalSignIn;
  } = {},
) {
  const fake = fakeNlm(script);
  const studio = skeleton({
    questions: [studioAccountQuestion],
    checks: (inspect) =>
      studioSignInChecksFor(
        studio.stateRoot,
        foundAt(fake.nlm),
        {
          timeoutMilliseconds: 10_000,
          signInMilliseconds: options.signInMilliseconds ?? 20_000,
        },
        { PATH: `${fake.root}:/usr/bin:/bin` },
        options.screen ?? { ok: true },
      )(inspect),
  });
  mkdirSync(studio.stateRoot, { recursive: true });
  writeFileSync(
    join(studio.stateRoot, "settings.json"),
    JSON.stringify({ "studio-account": options.account ?? studioAccount }),
  );
  return { fake, studio };
}

const signIns = (calls: readonly string[]) =>
  calls.filter((call) => call === "login");

describe("setup hands the person NotebookLM's own sign-in", () => {
  test("starts nlm login once and is ready when the studio-account Setting's account signed in; a rerun starts none", async () => {
    const { fake, studio } = mac({
      check: "expired",
      signIn: { output: "sign-in-done", leaves: "signed-in" },
    });
    expect(await studio.run(["setup"])).toMatchObject({
      causeCode: "SUCCESS_COMPLETED",
      exitCode: 0,
      data: { fixed: ["studio.signed-in"], status: "pass" },
    });
    expect(await studio.run(["setup"])).toMatchObject({
      causeCode: "SUCCESS_UNCHANGED",
    });
    expect(signIns(fake.calls())).toEqual(["login"]);
    expect(studio.outputs.join("")).not.toContain("example.com");
  });

  test("another account signing in is a fail with the person repair, names neither account, and starts nothing more", async () => {
    const { fake, studio } = mac(
      {
        check: "no-profile",
        signIn: { output: "sign-in-done", leaves: "signed-in" },
      },
      { account: otherAccount },
    );
    const result = await studio.run(["setup"]);
    expect(result).toMatchObject({
      causeCode: "DOMAIN_SETUP_UNFINISHED",
      exitCode: 3,
    });
    expect(result.message).toContain("studio.signed-in fail");
    expect(result.message).toContain("a different account");
    expect(await studio.run(["setup"])).toMatchObject({
      causeCode: "DOMAIN_SETUP_CHECK_FAILED",
    });
    expect(signIns(fake.calls())).toEqual(["login"]);
    expect(studio.outputs.join("")).not.toContain("example.com");
  });

  test("a sign-in nobody finishes is stopped at its time limit with its browser, and says what to do next", async () => {
    const { fake, studio } = mac(
      {
        check: "expired",
        signIn: { output: "sign-in-done", sleepSeconds: 60 },
      },
      { signInMilliseconds: 3000 },
    );
    const result = await studio.run(["setup"]);
    expect(result).toMatchObject({
      causeCode: "DOMAIN_SETUP_UNFINISHED",
      exitCode: 3,
      effects: { completed: ["studio.signed-in"], uncertain: [] },
    });
    expect(result.message).toContain(
      "Nobody finished the NotebookLM sign-in within 3 seconds, so Setup stopped.",
    );
    expect(result.message).toContain("run agent-content-studio setup again");
    expect(fake.browserPid()).toBeGreaterThan(0);
    expect(processLives(fake.browserPid())).toBe(false);
  });

  test("when nobody sets another limit, nlm login may run for 10 minutes", async () => {
    const fake = fakeNlm({
      check: "expired",
      signIn: { output: "sign-in-done", leaves: "signed-in" },
    });
    const limits: (number | undefined)[] = [];
    const studio = skeleton({
      questions: [studioAccountQuestion],
      checks: (inspect) =>
        studioSignInChecksFor(
          studio.stateRoot,
          foundAt(fake.nlm),
          undefined,
          { PATH: `${fake.root}:/usr/bin:/bin` },
          { ok: true },
        )(inspect).map((check) => {
          const { fix } = check;
          return fix === undefined
            ? check
            : {
                ...check,
                fix: {
                  ...fix,
                  run: (change) =>
                    fix.run((request) => {
                      if (request.args.join(" ") === "login")
                        limits.push(request.timeoutMilliseconds);
                      return change(request);
                    }),
                },
              };
        }),
    });
    mkdirSync(studio.stateRoot, { recursive: true });
    writeFileSync(
      join(studio.stateRoot, "settings.json"),
      JSON.stringify({ "studio-account": studioAccount }),
    );
    await studio.run(["setup"]);
    expect(limits).toEqual([600_000]);
  });

  test.each([
    { args: ["setup", "--no-input"], causeCode: "DOMAIN_SETUP_CHECK_FAILED" },
    { args: ["setup", "plan"], causeCode: "SUCCESS_UNCHANGED" },
    { args: ["doctor"], causeCode: "DOMAIN_SETUP_CHECK_FAILED" },
  ])("$args starts no sign-in", async ({ args, causeCode }) => {
    const { fake, studio } = mac({ check: "expired" });
    const result = await studio.run(args);
    expect(result.causeCode).toBe(causeCode);
    expect(result.message).toContain("studio.signed-in");
    expect(fake.calls()).toEqual(["login --check"]);
  });

  test("with no usable screen the sign-in is a person repair that names the way in, and nothing starts", async () => {
    const { fake, studio } = mac({ check: "expired" }, { screen: noScreen });
    const result = await studio.run(["setup"]);
    expect(result).toMatchObject({
      causeCode: "DOMAIN_SETUP_CHECK_FAILED",
      data: {
        checks: [
          {
            id: "studio.signed-in",
            status: "fail",
            repair: {
              applicability: "person",
              action:
                "Run agent-content-studio setup at this Mac's own screen, or through screen sharing, to sign in to NotebookLM: this run came in over SSH",
            },
          },
        ],
      },
    });
    expect(fake.calls()).toEqual(["login --check"]);
  });
});

const exited = (name: StartOutput): ProgramEnding => {
  const { exitCode, stdout, stderr } = studioSignInOutput(name);
  return {
    kind: "exited",
    exitCode: exitCode ?? 1,
    stdout,
    stderr,
    truncated: false,
  };
};

function driven(
  profiles: StartOutput | ProgramEnding,
  signIn: readonly {
    readonly takes: number;
    readonly ends: StartOutput | ProgramEnding;
  }[] = [],
  account = studioAccount,
) {
  let clock = 1000;
  const calls: { args: readonly string[]; limit: number }[] = [];
  const queue = [...signIn];
  const ending = (each: StartOutput | ProgramEnding) =>
    typeof each === "string" ? exited(each) : each;
  const start: StartProgram = (_change, args, { timeoutMilliseconds }) => {
    calls.push({ args, limit: timeoutMilliseconds });
    if (args[0] === "config") return Promise.resolve(exited("default-profile"));
    if (args[1] === "profile") return Promise.resolve(ending(profiles));
    const next = queue.shift();
    if (next === undefined)
      return Promise.reject(new Error("The fake nlm has no more sign-ins."));
    clock += next.takes;
    return Promise.resolve(ending(next.ends));
  };
  const fix = studioSignInFix({
    account: { ok: true, value: account },
    start,
    now: () => clock,
    limitMilliseconds: 600_000,
  });
  const run = () =>
    fix.run(() => Promise.reject(new Error("no program in this test")));
  return { fix, run, calls };
}

const started = (calls: ReturnType<typeof driven>["calls"]) =>
  calls.filter(({ args }) => args.length === 1);

const ended = { kind: "ended", exitCode: 0, said: "" } as const;

describe("the NotebookLM sign-in stays open for Setup's whole time limit", () => {
  test("nlm's own 5-minute end starts it once more with the time that is left", async () => {
    const { run, calls } = driven("profiles-none", [
      { takes: 300_000, ends: "sign-in-timeout" },
      { takes: 20_000, ends: "sign-in-done" },
    ]);
    expect(await run()).toEqual(ended);
    expect(started(calls).map(({ limit }) => limit)).toEqual([
      600_000, 300_000,
    ]);
  });

  test("once the time is used up it starts no more and hands the step to the person", async () => {
    const { run, calls } = driven("profiles-none", [
      { takes: 300_000, ends: "sign-in-timeout" },
      { takes: 300_000, ends: "sign-in-timeout" },
    ]);
    expect(await run()).toMatchObject({
      kind: "person",
      signIns: "stop",
      said: "Nobody finished the NotebookLM sign-in within 10 minutes, so Setup stopped. nlm ends each sign-in after 5 minutes and has no setting to wait longer, so Setup started it again while its own time lasted. When the person is at the screen, run agent-content-studio setup again.",
    });
    expect(started(calls)).toHaveLength(2);
  });

  test("any other failure is not tried again, and none of nlm's words are printed", async () => {
    const { run, calls } = driven("profiles-none", [
      { takes: 10, ends: "sign-in-refused" },
    ]);
    const ending = await run();
    expect(ending).toEqual({
      kind: "person",
      signIns: "go-on",
      said: "nlm login exited 1 and reported no sign-in. Run nlm login yourself to see why, then run agent-content-studio setup again.",
    });
    expect(started(calls)).toHaveLength(1);
  });

  test("a sign-in whose end is not confirmed stays unconfirmed", async () => {
    const { run } = driven("profiles-none", [
      { takes: 10, ends: { kind: "unconfirmed", cause: "made-up cause" } },
    ]);
    expect(await run()).toEqual({
      kind: "unconfirmed",
      cause: "made-up cause",
    });
  });

  const notStarted: ProgramEnding = {
    kind: "not-started",
    cause: "nlm is not installed.",
    repair: "Install nlm.",
  };
  test.each([
    ["the profile list", driven(notStarted)],
    ["the sign-in", driven("profiles-none", [{ takes: 0, ends: notStarted }])],
  ])("an nlm that never started %s stays unconfirmed", async (_label, mac) => {
    expect(await mac.run()).toEqual({
      kind: "unconfirmed",
      cause: "nlm is not installed.",
    });
  });
});

describe("the NotebookLM sign-in never replaces another account's saved sign-in", () => {
  test.each([
    "profiles-other-account",
    "profiles-invalid",
    "profiles-unknown-account",
  ] as const)(
    "%s: nothing starts, and the step is the person's",
    async (profiles) => {
      const { run, calls } = driven(profiles);
      const ending = await run();
      expect(ending).toMatchObject({ kind: "person", signIns: "go-on" });
      expect(started(calls)).toEqual([]);
      expect(JSON.stringify(ending)).not.toContain("@");
    },
  );

  test.each([
    "profiles-other-account",
    "profiles-invalid",
    "profiles-unknown-account",
  ] as const)(
    "%s gets the separate-profile repair Doctor prints for another account",
    async (profiles) => {
      const ending = JSON.stringify(await driven(profiles).run());
      expect(ending).toContain("nlm login --profile <a new profile name>");
      expect(ending).not.toContain("--clear");
    },
  );

  test.each([
    { profiles: "profiles-crashed" as const, kind: "person" },
    { profiles: { kind: "timed-out" } as const, kind: "person" },
    {
      profiles: { ...exited("profiles-none"), truncated: true },
      kind: "person",
    },
    {
      profiles: { kind: "unconfirmed", cause: "made-up" } as const,
      kind: "unconfirmed",
    },
  ])(
    "a profile list that cannot be read ($profiles) starts nothing",
    async ({ profiles, kind }) => {
      const { run, calls } = driven(profiles);
      expect(await run()).toMatchObject({ kind });
      expect(started(calls)).toEqual([]);
    },
  );

  test.each([
    ["profiles-none", studioAccount],
    ["profiles-same-account", studioAccount],
    ["profiles-folded-account", foldedAccount],
  ] as const)("%s lets the sign-in start", async (profiles, account) => {
    const { run, calls } = driven(
      profiles,
      [{ takes: 10, ends: "sign-in-done" }],
      account,
    );
    expect(await run()).toEqual(ended);
    expect(started(calls)).toHaveLength(1);
  });

  test("no nlm call Setup makes carries a flag, so none can clear, force, import or attach", async () => {
    const runs = [
      driven("profiles-none", [
        { takes: 300_000, ends: "sign-in-timeout" },
        { takes: 10, ends: "sign-in-done" },
      ]),
      driven("profiles-other-account"),
      driven("profiles-none", [{ takes: 10, ends: "sign-in-refused" }]),
    ];
    for (const each of runs) await each.run();
    const calls = runs.flatMap((each) => each.calls.map(({ args }) => args));
    expect(new Set(calls.map((args) => args.join(" ")))).toEqual(
      new Set([
        "config get auth.default_profile",
        "login profile list",
        "login",
      ]),
    );
    expect(runs[0]?.fix).toMatchObject({ program: "nlm login", person: true });
  });

  test("without a usable studio-account Setting nothing starts", async () => {
    const calls: unknown[] = [];
    const fix = studioSignInFix({
      account: {
        ok: false,
        cause: "made-up unset",
        repair: "made-up repair",
        applicability: "setup",
      },
      start: (...args) => {
        calls.push(args);
        return Promise.reject(new Error("nothing should start"));
      },
      now: () => 0,
      limitMilliseconds: 1000,
    });
    expect(
      await fix.run(() => Promise.reject(new Error("nothing should run"))),
    ).toEqual({
      kind: "person",
      said: "made-up unset. made-up repair.",
      signIns: "go-on",
    });
    expect(calls).toEqual([]);
  });
});
