import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { localChecks } from "../src/doctor/local.ts";
import { unknownReport } from "../src/doctor/rules.ts";
import type {
  Check,
  FixEnding,
  FixProgram,
  Question,
} from "../src/doctor/rules.ts";
import { fieldOf } from "../src/settings/rules.ts";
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
  const program: FixProgram = (tool, args) => {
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

function question(setting: string, allowed: readonly string[]): Question {
  return {
    setting,
    text: `Which ${setting} should the made-up check use?`,
    allowed: allowed.join(" or "),
    secret: false,
    parse: (value) =>
      allowed.includes(value)
        ? { ok: true, value }
        : { ok: false, cause: `not ${allowed.join(" or ")}` },
  };
}

const colour = question("made-up-colour", ["red", "blue"]);
const size = question("made-up-size", ["small", "large"]);

function storedSettings(stateRoot: string): unknown {
  const file = join(stateRoot, "settings.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
}

function askingCheck(stateRoot: () => string, settings: readonly string[]) {
  return (): readonly Check[] => [
    {
      id: "tools.pinned",
      requires: [],
      settings,
      look: () => {
        const stored = storedSettings(stateRoot());
        const unset = settings.filter(
          (setting) => fieldOf(stored, setting) === undefined,
        );
        return Promise.resolve(
          unset.length === 0
            ? {
                status: "pass",
                cause: "Every made-up value is set.",
                repair: null,
              }
            : {
                status: "fail",
                cause: `${unset.join(", ")} not set.`,
                repair: {
                  applicability: "setup",
                  action:
                    "Answer the made-up questions: run agent-content-studio setup",
                },
              },
        );
      },
    },
  ];
}

function askingStudio(options: {
  readonly terminal: boolean;
  readonly answers?: ReadonlyMap<string, string>;
}) {
  const asked: string[] = [];
  let root = "";
  const studio = skeleton({
    checks: askingCheck(() => root, [colour.setting, size.setting]),
    questions: [colour, size],
    prompt: {
      terminal: options.terminal,
      ask: (put) => {
        asked.push(put.setting);
        return Promise.resolve(options.answers?.get(put.setting));
      },
    },
  });
  root = studio.stateRoot;
  return { studio, asked };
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
  expect(plan.message).toContain(
    "packages.locked: bun install --frozen-lockfile",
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

test("--no-input with two missing values exits with one cause that lists every missing value, its question, allowed values and flag", async () => {
  const { studio, asked } = askingStudio({ terminal: true });
  const result = await studio.run(["setup", "--no-input"]);
  expect(result).toMatchObject({
    causeCode: "DOMAIN_SETUP_INPUT_NEEDED",
    exitCode: 3,
    outcome: "refused",
    transactionState: "unchanged",
    data: {
      missing: [
        {
          setting: "made-up-colour",
          question: colour.text,
          allowed: "red or blue",
          flag: "--made-up-colour",
          cause: "not set",
        },
        {
          setting: "made-up-size",
          question: size.text,
          allowed: "small or large",
          flag: "--made-up-size",
          cause: "not set",
        },
      ],
    },
  });
  expect(result.message).toContain("--made-up-colour");
  expect(result.message).toContain("--made-up-size");
  expect(asked).toEqual([]);
  expect(storedSettings(studio.stateRoot)).toBeUndefined();
});

test("without a terminal, setup never prompts and stops once with every missing value", async () => {
  const { studio, asked } = askingStudio({ terminal: false });
  expect(await studio.run(["setup"])).toMatchObject({
    causeCode: "DOMAIN_SETUP_INPUT_NEEDED",
    data: {
      missing: [{ flag: "--made-up-colour" }, { flag: "--made-up-size" }],
    },
  });
  expect(asked).toEqual([]);
});

test("a flag value is checked, written to the user Settings file, and the check then passes", async () => {
  const { studio, asked } = askingStudio({ terminal: true });
  const result = await studio.run([
    "setup",
    "--made-up-colour",
    "red",
    "--made-up-size",
    "large",
  ]);
  expect(result).toMatchObject({
    causeCode: "SUCCESS_COMPLETED",
    exitCode: 0,
    effects: { completed: ["settings.user"] },
    data: { written: ["made-up-colour", "made-up-size"], status: "pass" },
  });
  expect(asked).toEqual([]);
  expect(storedSettings(studio.stateRoot)).toEqual({
    "made-up-colour": "red",
    "made-up-size": "large",
  });
  expect(await studio.run(["setup"])).toMatchObject({
    causeCode: "SUCCESS_UNCHANGED",
    data: { written: [] },
  });
  expect(asked).toEqual([]);
});

test("a flag value that fails its check is listed with its cause and nothing is written", async () => {
  const { studio } = askingStudio({ terminal: false });
  const result = await studio.run([
    "setup",
    "--made-up-colour",
    "green",
    "--made-up-size",
    "small",
  ]);
  expect(result).toMatchObject({
    causeCode: "DOMAIN_SETUP_INPUT_NEEDED",
    data: {
      missing: [{ setting: "made-up-colour", cause: "not red or blue" }],
    },
  });
  expect(result.message).not.toContain("green");
  expect(storedSettings(studio.stateRoot)).toBeUndefined();
});

test("an existing user Setting wins over the prompt, and the prompt asks only for what is missing", async () => {
  const { studio, asked } = askingStudio({
    terminal: true,
    answers: new Map([["made-up-size", "small"]]),
  });
  mkdirSync(studio.stateRoot, { recursive: true });
  writeFileSync(
    join(studio.stateRoot, "settings.json"),
    '{ "made-up-colour": "blue" }\n',
  );
  expect(await studio.run(["setup"])).toMatchObject({
    causeCode: "SUCCESS_COMPLETED",
    data: { written: ["made-up-size"] },
  });
  expect(asked).toEqual(["made-up-size"]);
  expect(storedSettings(studio.stateRoot)).toEqual({
    "made-up-colour": "blue",
    "made-up-size": "small",
  });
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

test("setup plan lists each value it would ask for, with its question, allowed values and flag", async () => {
  const { studio, asked } = askingStudio({ terminal: true });
  expect(await studio.run(["setup", "plan"])).toMatchObject({
    exitCode: 0,
    data: {
      fixes: [],
      questions: [
        {
          setting: "made-up-colour",
          question: colour.text,
          allowed: "red or blue",
          flag: "--made-up-colour",
        },
        { setting: "made-up-size", flag: "--made-up-size" },
      ],
    },
  });
  expect(asked).toEqual([]);
});

test("a user Settings file that is not a JSON object stops setup before any change", async () => {
  const { studio } = askingStudio({ terminal: false });
  mkdirSync(studio.stateRoot, { recursive: true });
  writeFileSync(join(studio.stateRoot, "settings.json"), "[]\n");
  const result = await studio.run(["setup", "--made-up-colour", "red"]);
  expect(result).toMatchObject({
    causeCode: "DOMAIN_STATE_UNREADABLE",
    exitCode: 3,
    transactionState: "unchanged",
  });
  expect(result.message).toContain("cannot be read as a JSON object");
  expect(readFileSync(join(studio.stateRoot, "settings.json"), "utf8")).toBe(
    "[]\n",
  );
});

test("setup plan refuses a user Settings file that is not a JSON object, as setup does", async () => {
  const { studio } = askingStudio({ terminal: false });
  mkdirSync(studio.stateRoot, { recursive: true });
  writeFileSync(join(studio.stateRoot, "settings.json"), "[]\n");
  const result = await studio.run(["setup", "plan"]);
  expect(result).toMatchObject({
    causeCode: "DOMAIN_STATE_UNREADABLE",
    exitCode: 3,
  });
  expect(result.message).toContain("cannot be read as a JSON object");
  expect(readFileSync(join(studio.stateRoot, "settings.json"), "utf8")).toBe(
    "[]\n",
  );
});

test("a flag beats the stored user Setting", async () => {
  const { studio, asked } = askingStudio({ terminal: true });
  mkdirSync(studio.stateRoot, { recursive: true });
  writeFileSync(
    join(studio.stateRoot, "settings.json"),
    '{ "made-up-colour": "blue", "made-up-size": "small" }\n',
  );
  expect(await studio.run(["setup", "--made-up-colour", "red"])).toMatchObject({
    causeCode: "SUCCESS_COMPLETED",
    data: { written: ["made-up-colour"] },
  });
  expect(asked).toEqual([]);
  expect(storedSettings(studio.stateRoot)).toEqual({
    "made-up-colour": "red",
    "made-up-size": "small",
  });
});

test("a rerun with the same flag writes nothing", async () => {
  const { studio } = askingStudio({ terminal: false });
  const flags = ["--made-up-colour", "red", "--made-up-size", "large"];
  await studio.run(["setup", ...flags]);
  const before = readFileSync(join(studio.stateRoot, "settings.json"), "utf8");
  expect(await studio.run(["setup", ...flags])).toMatchObject({
    causeCode: "SUCCESS_UNCHANGED",
    effects: { completed: [] },
    data: { written: [] },
  });
  expect(readFileSync(join(studio.stateRoot, "settings.json"), "utf8")).toBe(
    before,
  );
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

test("setup plan with Questions leaves the user Settings file unchanged", async () => {
  const { studio, asked } = askingStudio({ terminal: true });
  mkdirSync(studio.stateRoot, { recursive: true });
  const seeded = '{ "made-up-colour": "blue" }\n';
  writeFileSync(join(studio.stateRoot, "settings.json"), seeded);
  const plan = await studio.run(["setup", "plan"]);
  expect(plan).toMatchObject({
    exitCode: 0,
    data: { questions: [{ setting: "made-up-size" }] },
  });
  expect(asked).toEqual([]);
  expect(readFileSync(join(studio.stateRoot, "settings.json"), "utf8")).toBe(
    seeded,
  );
});
