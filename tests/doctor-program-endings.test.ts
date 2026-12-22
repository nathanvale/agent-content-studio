import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkoutChecks } from "../src/commands/doctor-wiring.ts";
import { driveKeepChecksFor } from "../src/commands/keep-wiring.ts";
import { programFind } from "../src/commands/program-find.ts";
import { studioSignInChecksFor } from "../src/commands/studio-wiring.ts";
import type { Wiring } from "../src/commands/wiring.ts";
import { programEnding } from "../src/commands/program-start.ts";
import type { ProgramEnding, ProgramRun } from "../src/doctor/rules.ts";
import { fakeGog } from "./support/fakes/keep-checks-fake-gog.ts";
import { keepAccount, keepFolder } from "./support/fakes/keep-checks-gog.ts";
import { studioAccount } from "./support/fakes/studio-checks.ts";
import { foundAt, miseWhichFindsNone } from "./support/program-ready.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

setDefaultTimeout(30_000);

type Stub = { readonly body: string; readonly mode?: number };

const flood = "head -c 5000000 /dev/zero | tr '\\0' x";
const stoppedLate = "trap 'exit 1' TERM; sleep 5 & wait";

const namedCause = "Fix what the cause names, then run";
const checkOnline = "Wait a minute and check that this Mac is online, then run";

function programIn(root: string, name: string, { body, mode }: Stub): string {
  const path = join(root, name);
  writeFileSync(path, `#!/bin/sh\n${body}\n`, { mode: mode ?? 0o755 });
  return path;
}

function stateIn(root: string): string {
  const state = join(root, "state");
  mkdirSync(state);
  writeFileSync(
    join(state, "settings.json"),
    JSON.stringify({
      "studio-account": studioAccount,
      "keep-account": keepAccount,
      "keep-folder": keepFolder,
    }),
  );
  return state;
}

const limitFor = (stub: Stub) => ({
  timeoutMilliseconds: /exec sleep|trap/.test(stub.body) ? 1000 : 10_000,
});

const leavingOneRunning =
  (run: ProgramRun, args: string): ProgramRun =>
  async (request) => {
    const ran = await run(request);
    return ran.kind === "ran" && request.args.join(" ").includes(args)
      ? { ...ran, terminationConfirmed: false }
      : ran;
  };

async function letSurvivorGo(folder: string) {
  await Bun.spawn(["sh", "-c", "echo go > release.pipe; cat reaped.pipe"], {
    cwd: folder,
  }).exited;
}

async function doctorSays(checks: Wiring["checks"]) {
  const { exitCode, message } = await skeleton({ checks }).run(["doctor"]);
  return { exitCode, message };
}

async function expectUnknown(checks: Wiring["checks"], says: string) {
  const ran = await doctorSays(checks);
  expect(ran.exitCode, ran.message).toBe(75);
  expect(ran.message).toContain(says);
}

function keepChecks(stub: Stub): Wiring["checks"] {
  const ready = fakeGog();
  const root = testFolder("program-endings-");
  const gog = programIn(root, "gog", {
    body: `case "$*" in *"--check"*) ${stub.body} ;; *) exec "${ready.gog}" "$@" ;; esac`,
  });
  return driveKeepChecksFor(stateIn(root), foundAt(gog), {
    ...limitFor(stub),
    now: () => Date.parse("2026-12-20T09:00:00Z"),
  });
}

function studioChecks(stub: Stub): Wiring["checks"] {
  const root = testFolder("program-endings-");
  const nlm = programIn(root, "nlm", stub);
  return studioSignInChecksFor(
    stateIn(root),
    foundAt(nlm),
    limitFor(stub),
    {},
    { ok: true },
  );
}

function toolsChecks(stub: Stub): Wiring["checks"] {
  const root = testFolder("program-endings-");
  return checkoutChecks(root, programIn(root, "mise", stub), limitFor(stub));
}

const partOfOutput =
  "gave only part of its output: it wrote more than Content Studio reads, or another process kept that output open.";

const outputKeptOpen = `"${process.execPath}" -e 'Bun.spawn(["sleep", "4"], { detached: true, stdio: ["ignore", "inherit", "ignore"] }).unref()'; echo '{}'`;

const outlivesStop = `mkfifo release.pipe reaped.pipe
perl -e '
  my $group = getpgrp(0); setpgrp(0, 0); alarm 60;
  my $child = fork;
  unless ($child) { setpgrp(0, $group); sleep 20; exit }
  open(my $in, "<", "release.pipe"); waitpid($child, 0);
  open(my $out, ">", "reaped.pipe");
' >&- 2>&- &
exec sleep 20`;

const signalled =
  "was stopped by a signal before it finished: it crashed, or something on this Mac stopped it.";

describe("a gog that gives no answer makes the Keep check unknown, naming how it ended", () => {
  test.each([
    [
      "past its time limit",
      "exec sleep 5",
      "did not finish within its 1-second time limit.",
      checkOnline,
    ],
    [
      "past its time limit, though it exits with a code when stopped",
      stoppedLate,
      "did not finish within its 1-second time limit.",
      checkOnline,
    ],
    ["stopped by a signal", "kill -KILL $$", signalled, namedCause],
    [
      "cut short",
      flood,
      "gave only part of its output: it wrote more than the Keep Port reads, or another process kept that output open.",
      namedCause,
    ],
  ])("%s", async (_label, body, cause, repair) => {
    await expectUnknown(
      keepChecks({ body }),
      `keep.account.signed-in unknown: gog auth list --check ${cause} Next (wait): ${repair}`,
    );
  });

  test("with a process left running", async () => {
    const checks = keepChecks({ body: "echo '{}'" });
    await expectUnknown(
      (inspect) => checks(leavingOneRunning(inspect, "--check")),
      `keep.account.signed-in unknown: gog auth list --check left a process running after it exited, so the Keep Port cannot trust its answer. Next (wait): ${namedCause}`,
    );
  });

  test("not started", async () => {
    const root = testFolder("program-endings-");
    const gog = programIn(root, "gog", { body: "exit 0", mode: 0o644 });
    const ran = await doctorSays(
      driveKeepChecksFor(stateIn(root), foundAt(gog)),
    );
    expect(ran.exitCode, ran.message).toBe(75);
    expect(ran.message).toContain(
      "keep.client.present unknown: gog did not start: EACCES: permission denied",
    );
    expect(ran.message).toContain(namedCause);
    expect(ran.message).not.toContain("online");
  });
});

describe("an nlm that gives no answer makes the Studio check unknown, naming how it ended", () => {
  test.each([
    [
      "past its time limit",
      "exec sleep 5",
      "did not finish within its 1-second time limit.",
      checkOnline,
    ],
    [
      "past its time limit, though it exits with a code when stopped",
      stoppedLate,
      "did not finish within its 1-second time limit.",
      checkOnline,
    ],
    ["stopped by a signal", "kill -KILL $$", signalled, namedCause],
    [
      "cut short",
      flood,
      "gave only part of its output: it wrote more than the Studio Port reads, or another process kept that output open.",
      namedCause,
    ],
  ])("%s", async (_label, body, cause, repair) => {
    await expectUnknown(
      studioChecks({ body }),
      `studio.signed-in unknown: nlm login --check ${cause} Next (wait): ${repair}`,
    );
  });

  test("with a process left running", async () => {
    const checks = studioChecks({ body: "echo Authentication valid" });
    await expectUnknown(
      (inspect) => checks(leavingOneRunning(inspect, "--check")),
      `studio.signed-in unknown: nlm login --check left a process running after it exited, so the Studio Port cannot trust its answer. Next (wait): ${namedCause}`,
    );
  });

  test("not started", async () => {
    const ran = await doctorSays(studioChecks({ body: "exit 0", mode: 0o644 }));
    expect(ran.exitCode, ran.message).toBe(75);
    expect(ran.message).toContain(
      "studio.signed-in unknown: nlm did not start: EACCES: permission denied",
    );
    expect(ran.message).toContain(namedCause);
    expect(ran.message).not.toContain("online");
  });
});

describe("a mise that gives no answer makes the tools check unknown, naming how it ended", () => {
  test.each([
    [
      "past its time limit",
      "exec sleep 5",
      "did not finish within its time limit.",
    ],
    [
      "past its time limit, though it exits with a code when stopped",
      stoppedLate,
      "did not finish within its time limit.",
    ],
    ["stopped by a signal", "kill -KILL $$", signalled],
    ["cut short", flood, partOfOutput],
    [
      "cut short by a process outside its group that keeps the output open",
      outputKeptOpen,
      partOfOutput,
    ],
  ])("%s", async (_label, body, cause) => {
    await expectUnknown(
      toolsChecks({ body }),
      `tools.pinned unknown: mise ls ${cause} Next (wait): ${namedCause}`,
    );
  });

  test("past its time limit, with a process that outlives being stopped; Setup still calls that ending unconfirmed", async () => {
    const endings: ProgramEnding[] = [];
    const checks = toolsChecks({ body: outlivesStop });
    await expectUnknown(
      (inspect) =>
        checks(async (request) => {
          const ran = await inspect({
            ...request,
            timeoutMilliseconds: 3000,
          });
          endings.push(programEnding("mise install", ran));
          await letSurvivorGo(String(request.workingFolder));
          return ran;
        }),
      `tools.pinned unknown: mise ls did not finish within its time limit, and a process it started could not be stopped. Next (wait): ${namedCause}`,
    );
    expect(endings).toEqual([
      {
        kind: "unconfirmed",
        cause:
          "mise install did not finish within its time limit, and a process it started could not be stopped.",
      },
    ]);
  });

  test.each([
    ["with a process left running", "echo '{}'"],
    ["with a process left running, which comes before cut-short output", flood],
  ])("%s", async (_label, body) => {
    const checks = toolsChecks({ body });
    await expectUnknown(
      (inspect) => checks(leavingOneRunning(inspect, "ls")),
      `tools.pinned unknown: mise ls left a process running after it exited, so Content Studio cannot trust its answer. Next (wait): ${namedCause}`,
    );
  });

  test("not started", async () => {
    await expectUnknown(
      toolsChecks({ body: "exit 0", mode: 0o644 }),
      "tools.pinned unknown: mise did not start: EACCES: permission denied",
    );
  });
});

const tool = "made-up-tool-not-installed";

function findingChecks(stub: Stub) {
  const root = testFolder("program-endings-");
  const find = programFind(root, programIn(root, "mise", stub), tool);
  const state = stateIn(root);
  const quick =
    (checks: Wiring["checks"]): Wiring["checks"] =>
    (inspect) =>
      checks((request) => inspect({ ...request, ...limitFor(stub) }));
  return {
    keep: quick(driveKeepChecksFor(state, find)),
    studio: quick(studioSignInChecksFor(state, find)),
  };
}

const untold = `${tool} is not on PATH, and Content Studio cannot tell whether mise has it: `;

describe("a mise that cannot say whether it has gog or nlm makes their checks unknown, never fail", () => {
  test.each([
    [
      "past its time limit",
      { body: "exec sleep 5" },
      `mise which ${tool} did not finish within its 10-second time limit.`,
    ],
    [
      "stopped by a signal",
      { body: "kill -KILL $$" },
      `mise which ${tool} ${signalled}`,
    ],
    ["cut short", { body: flood }, `mise which ${tool} ${partOfOutput}`],
    [
      "not started",
      { body: "exit 0", mode: 0o644 },
      "mise did not start: EACCES: permission denied",
    ],
    [
      "answering with no absolute path",
      { body: "echo made-up/bin/tool" },
      `mise which ${tool} printed no absolute path.`,
    ],
    [
      "refusing a config file it does not trust",
      {
        body: `echo "mise ERROR error parsing config file: made-up/mise.toml for ${studioAccount}" >&2; echo "mise ERROR Config files in made-up/mise.toml are not trusted." >&2; exit 1`,
      },
      `mise which ${tool} exited 1: mise ERROR error parsing config file: made-up/mise.toml for <an account>.`,
    ],
    [
      "refusing one of its own settings",
      {
        body: `echo "error: invalid value 'abc' for 'jobs': invalid digit found in string" >&2; exit 2`,
      },
      `mise which ${tool} exited 2: error: invalid value 'abc' for 'jobs': invalid digit found in string.`,
    ],
    [
      "failing about another tool",
      {
        body: `echo "mise ERROR other-${tool} is not a mise bin." >&2; exit 1`,
      },
      `mise which ${tool} exited 1: mise ERROR other-${tool} is not a mise bin.`,
    ],
    [
      "having the tool, but not for this repository",
      {
        body: `echo "mise ERROR ${tool} is a mise bin however it is not currently active." >&2; exit 1`,
      },
      `mise which ${tool} exited 1: mise ERROR ${tool} is a mise bin however it is not currently active.`,
    ],
    [
      "failing without a word",
      { body: "exit 1" },
      `mise which ${tool} exited 1 and printed no reason.`,
    ],
  ] as const)("%s", async (_label, stub, cause) => {
    const { keep, studio } = findingChecks(stub);
    const repair = (install: string) =>
      cause.endsWith(".")
        ? ` Next (wait): Fix what the cause names, or install ${install} if this Mac does not have it, then run agent-content-studio doctor.`
        : "";
    await expectUnknown(
      keep,
      `keep.client.present unknown: ${untold}${cause}${repair("gog")}`,
    );
    await expectUnknown(
      studio,
      `studio.signed-in unknown: ${untold}${cause}${repair("nlm (the notebooklm-mcp-cli package)")}`,
    );
  });

  test("with a process left running", async () => {
    const { keep, studio } = findingChecks({ body: "echo /made-up/bin/tool" });
    const cause = `mise which ${tool} left a process running after it exited, so Content Studio cannot trust its answer.`;
    await expectUnknown(
      (inspect) => keep(leavingOneRunning(inspect, "which")),
      `keep.client.present unknown: ${untold}${cause}`,
    );
    await expectUnknown(
      (inspect) => studio(leavingOneRunning(inspect, "which")),
      `studio.signed-in unknown: ${untold}${cause}`,
    );
  });

  test.each([
    ["does not know the tool", miseWhichFindsNone],
    [
      "does not know the tool, after a warning",
      `echo "mise WARN made-up warning" >&2; ${miseWhichFindsNone}`,
    ],
  ])(
    "while a mise that %s fails both checks with the install repair",
    async (_label, body) => {
      const { keep, studio } = findingChecks({ body });
      const [noGog, noNlm] = [await doctorSays(keep), await doctorSays(studio)];
      expect([noGog.exitCode, noNlm.exitCode]).toEqual([3, 3]);
      expect(noGog.message).toContain(
        "keep.client.present fail: gog is not on",
      );
      expect(noGog.message).toContain("Next (person): Install gog");
      expect(noNlm.message).toContain("studio.signed-in fail: nlm is not on");
      expect(noNlm.message).toContain("Next (person): Install nlm");
    },
  );
  test("while the real mise, asked for a made-up tool, fails with the install repair", async () => {
    const mise = Bun.which("mise");
    if (mise === null)
      throw new Error("mise.toml pins the tools, so mise is on PATH.");
    const find = programFind(join(import.meta.dir, ".."), mise, tool);
    const state = stateIn(testFolder("program-endings-"));
    const ran = await doctorSays(studioSignInChecksFor(state, find));
    expect(ran.exitCode, ran.message).toBe(3);
    expect(ran.message).toContain("studio.signed-in fail: nlm is not on PATH");
  });
});
