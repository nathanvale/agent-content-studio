import { expect, test } from "bun:test";
import { localChecks } from "../src/doctor/local.ts";
import { unknownReport } from "../src/doctor/rules.ts";
import type { Check, FixEnding, FixProgram } from "../src/doctor/rules.ts";
import {
  FakeCheckout,
  installedAsLocked,
  pinnedBun,
} from "./support/fakes/checkout.ts";
import { skeleton } from "./support/skeleton.ts";

const ended: FixEnding = { kind: "ended", exitCode: 0, said: "" };

const turboOutOfStep = new Map([
  ...installedAsLocked,
  ["turbo", "made-up/node_modules/.bun/turbo@2.10.0/node_modules/turbo"],
]);

function machine(options: {
  readonly tools?: { kind: "missing" } | ReturnType<typeof pinnedBun>;
  readonly installed?: ReadonlyMap<string, string>;
  readonly packagesEnding?: FixEnding;
}) {
  const installed = new Map(options.installed ?? installedAsLocked);
  const ran: string[] = [];
  let tools = options.tools ?? pinnedBun(true);
  const program: FixProgram = (_change, tool, args) => {
    ran.push([tool, ...args].join(" "));
    if (tool === "mise") {
      tools = pinnedBun(true);
      return Promise.resolve(ended);
    }
    if (options.packagesEnding !== undefined)
      return Promise.resolve(options.packagesEnding);
    for (const [name, folder] of installedAsLocked) installed.set(name, folder);
    return Promise.resolve(ended);
  };
  const studio = skeleton({
    checks: () => localChecks(new FakeCheckout({ tools, installed }), program),
  });
  return { studio, ran };
}

test("on a checkout with a package out of step, setup runs bun install --frozen-lockfile and doctor then exits 0", async () => {
  const { studio, ran } = machine({ installed: turboOutOfStep });
  expect(await studio.run(["setup"])).toMatchObject({
    commandIdentity: "agent-content-studio.setup",
    causeCode: "SUCCESS_COMPLETED",
    exitCode: 0,
    transactionState: "completed",
    effects: { completed: ["packages.locked"], uncertain: [] },
    data: { fixed: ["packages.locked"], written: [], status: "pass" },
  });
  expect(ran).toEqual(["bun install --frozen-lockfile"]);
  expect(await studio.run(["doctor"])).toMatchObject({ exitCode: 0 });
});

test("setup plan lists the fix it would run and changes nothing", async () => {
  const { studio, ran } = machine({ installed: turboOutOfStep });
  const plan = await studio.run(["setup", "plan"]);
  expect(plan).toMatchObject({
    commandIdentity: "agent-content-studio.setup-plan",
    causeCode: "SUCCESS_UNCHANGED",
    exitCode: 0,
    transactionState: "unchanged",
    data: {
      fixes: [
        { id: "packages.locked", program: "bun install --frozen-lockfile" },
      ],
      person: [],
      questions: [],
    },
  });
  expect(plan.message).toBe(
    "Plan: Setup would run packages.locked: bun install --frozen-lockfile.",
  );
  expect(ran).toEqual([]);
  expect(await studio.run(["doctor"])).toMatchObject({ exitCode: 3 });
});

test("setup plan names a check that waits on a fix as one to look at again, and runs nothing", async () => {
  const { studio, ran } = machine({ tools: pinnedBun(false) });
  expect(await studio.run(["setup", "plan"])).toMatchObject({
    exitCode: 0,
    data: {
      fixes: [{ id: "tools.pinned", program: "mise install" }],
      again: ["packages.locked"],
    },
  });
  expect(ran).toEqual([]);
});

test("rerunning setup on a ready machine changes nothing and gives the unchanged success", async () => {
  const { studio, ran } = machine({ installed: turboOutOfStep });
  await studio.run(["setup"]);
  expect(await studio.run(["setup"])).toMatchObject({
    causeCode: "SUCCESS_UNCHANGED",
    exitCode: 0,
    transactionState: "unchanged",
    effects: { completed: [], remaining: [], uncertain: [] },
    data: { fixed: [], written: [], status: "pass" },
  });
  expect(ran).toEqual(["bun install --frozen-lockfile"]);
});

test("unknown never triggers a fix: setup runs nothing and exits 75 with a retry", async () => {
  const ran: string[] = [];
  const studio = skeleton({
    checks: () => [
      {
        id: "tools.pinned",
        requires: [],
        fix: {
          program: "made-up install",
          person: false,
          run: () => {
            ran.push("made-up install");
            return Promise.resolve(ended);
          },
        },
        look: () =>
          Promise.resolve(unknownReport("made-up mise could not tell.")),
      },
    ],
  });
  expect(await studio.run(["setup"])).toMatchObject({
    causeCode: "TRANSIENT_NOT_STARTED",
    exitCode: 75,
    transactionState: "unchanged",
    next: { kind: "retry" },
  });
  expect(await studio.run(["setup", "plan"])).toMatchObject({
    data: { fixes: [] },
  });
  expect(ran).toEqual([]);
});

test("a fresh checkout gets both fixes in one run: the waiting check is looked at again after its requirement is fixed", async () => {
  const { studio, ran } = machine({
    tools: pinnedBun(false),
    installed: turboOutOfStep,
  });
  expect(await studio.run(["setup"])).toMatchObject({
    causeCode: "SUCCESS_COMPLETED",
    effects: { completed: ["packages.locked", "tools.pinned"] },
    data: { fixed: ["tools.pinned", "packages.locked"], status: "pass" },
  });
  expect(ran).toEqual(["mise install", "bun install --frozen-lockfile"]);
});

test("person repairs are not run: setup stops once and lists every one", async () => {
  const personFail = (action: string) => () =>
    Promise.resolve({
      status: "fail" as const,
      cause: `made-up ${action} is needed.`,
      repair: {
        applicability: "person" as const,
        action: `Do the made-up ${action}, then run agent-content-studio setup`,
      },
    });
  const studio = skeleton({
    checks: () => [
      { id: "tools.pinned", requires: [], look: personFail("sign-in") },
      { id: "packages.locked", requires: [], look: personFail("download") },
    ],
  });
  const result = await studio.run(["setup"]);
  expect(result).toMatchObject({
    causeCode: "DOMAIN_SETUP_CHECK_FAILED",
    exitCode: 3,
    transactionState: "unchanged",
    data: { status: "fail" },
  });
  expect(result.message).toContain("Do the made-up sign-in");
  expect(result.message).toContain("Do the made-up download");
});

test("mise missing is a person repair, so setup runs nothing", async () => {
  const { studio, ran } = machine({
    tools: { kind: "missing" },
    installed: turboOutOfStep,
  });
  const result = await studio.run(["setup"]);
  expect(result).toMatchObject({ causeCode: "DOMAIN_SETUP_CHECK_FAILED" });
  expect(result.message).toContain("Install mise");
  expect(ran).toEqual([]);
});

test("a fix that exits non-zero leaves its check failing, and setup hands off with what still fails", async () => {
  const { studio } = machine({
    installed: turboOutOfStep,
    packagesEnding: {
      kind: "ended",
      exitCode: 1,
      said: "made-up lockfile drift",
    },
  });
  const result = await studio.run(["setup"]);
  expect(result).toMatchObject({
    causeCode: "DOMAIN_SETUP_UNFINISHED",
    exitCode: 3,
    outcome: "failed",
    transactionState: "completed",
    handoff: { owner: "human" },
  });
  expect(result.message).toContain(
    "bun install --frozen-lockfile exited 1: made-up lockfile drift",
  );
  expect(result.message).toContain("packages.locked fail");
});

test("a fix that never reaches a confirmed end leaves its change unconfirmed, and the next run tries again", async () => {
  const { studio, ran } = machine({
    installed: turboOutOfStep,
    packagesEnding: { kind: "unconfirmed", cause: "made-up time limit" },
  });
  expect(await studio.run(["setup"])).toMatchObject({
    causeCode: "DOMAIN_CHANGE_UNCONFIRMED",
    transactionState: "unknown",
    effects: { uncertain: ["packages.locked"] },
  });
  expect(await studio.run(["setup"])).toMatchObject({
    causeCode: "DOMAIN_CHANGE_UNCONFIRMED",
  });
  expect(ran).toHaveLength(2);
});

test("setup takes no --yes", async () => {
  expect(await skeleton().run(["setup", "--yes"])).toMatchObject({
    causeCode: "USAGE_INVALID_INVOCATION",
    exitCode: 2,
  });
});

test("a failing check with a Fix but a person repair never has its Fix run", async () => {
  const ran: string[] = [];
  const studio = skeleton({
    checks: () => [
      {
        id: "tools.pinned",
        requires: [],
        fix: {
          program: "made-up-fix",
          person: false,
          run: () => {
            ran.push("made-up-fix");
            return Promise.resolve(ended);
          },
        },
        look: () =>
          Promise.resolve({
            status: "fail",
            cause: "made-up sign-in is needed.",
            repair: {
              applicability: "person",
              action:
                "Do the made-up sign-in, then run agent-content-studio setup",
            },
          }),
      },
    ],
  });
  const result = await studio.run(["setup"]);
  expect(result).toMatchObject({
    causeCode: "DOMAIN_SETUP_CHECK_FAILED",
    transactionState: "unchanged",
  });
  expect(result.message).toContain("Do the made-up sign-in");
  expect(ran).toEqual([]);
  expect((await studio.run(["setup", "plan"])).data).toMatchObject({
    fixes: [],
  });
});

const keepNeedsSetup: Check = {
  id: "keep.folder.ready",
  requires: [],
  look: () =>
    Promise.resolve({
      status: "fail",
      cause: "The made-up keep-folder Setting is not set.",
      repair: {
        applicability: "setup",
        action:
          "Let Setup make a made-up Keep folder: run agent-content-studio setup",
      },
    }),
};

test("a setup repair with no Fix yet is listed as nothing Setup can run yet, and setup runs nothing for it", async () => {
  const studio = skeleton({
    checks: () => [...localChecks(new FakeCheckout()), keepNeedsSetup],
  });
  const result = await studio.run(["setup"]);
  expect(result).toMatchObject({
    causeCode: "DOMAIN_SETUP_CHECK_FAILED",
    exitCode: 3,
    transactionState: "unchanged",
  });
  expect(result.message).toContain(
    "Nothing Setup can run yet: keep.folder.ready.",
  );
  const plan = await studio.run(["setup", "plan"]);
  expect(plan.data).toMatchObject({
    fixes: [],
    notYet: [{ id: "keep.folder.ready" }],
  });
  expect(plan.message).toContain(
    "Nothing Setup can run yet: keep.folder.ready.",
  );
});

test("setup runs the Fixes it has and then names the setup repair it cannot run yet", async () => {
  const installed = new Map(turboOutOfStep);
  const program: FixProgram = () => {
    for (const [name, folder] of installedAsLocked) installed.set(name, folder);
    return Promise.resolve(ended);
  };
  const studio = skeleton({
    checks: () => [
      ...localChecks(new FakeCheckout({ installed }), program),
      keepNeedsSetup,
    ],
  });
  const result = await studio.run(["setup"]);
  expect(result).toMatchObject({
    causeCode: "DOMAIN_SETUP_UNFINISHED",
    effects: { completed: ["packages.locked"] },
  });
  expect(result.message).toContain(
    "Nothing Setup can run yet: keep.folder.ready.",
  );
});

test("when a later Fix stops setup early, it reports the newest look, not the first", async () => {
  const { studio, ran } = machine({
    tools: pinnedBun(false),
    installed: turboOutOfStep,
    packagesEnding: { kind: "unconfirmed", cause: "made-up time limit" },
  });
  const result = await studio.run(["setup"]);
  expect(result).toMatchObject({ causeCode: "DOMAIN_CHANGE_UNCONFIRMED" });
  expect(ran).toEqual(["mise install", "bun install --frozen-lockfile"]);
  expect(result.message).toContain("packages.locked fail");
  expect(result.message).not.toContain("tools.pinned fail");
});
