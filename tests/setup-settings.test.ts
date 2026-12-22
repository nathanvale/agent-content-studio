import { expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { writeMissingSetting } from "../src/commands/setup-settings.ts";
import { localChecks } from "../src/doctor/local.ts";
import type { Check, Question } from "../src/doctor/rules.ts";
import { fieldOf } from "../src/settings/rules.ts";
import { FakeCheckout, installedAsLocked } from "./support/fakes/checkout.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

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

test("a Setting another writer saves between the first read and the write survives", async () => {
  let root = "";
  const studio = skeleton({
    checks: askingCheck(() => root, [colour.setting]),
    questions: [colour],
    prompt: {
      terminal: true,
      ask: () => {
        writeFileSync(
          join(root, "settings.json"),
          '{ "made-up-other": "kept" }\n',
        );
        return Promise.resolve("red");
      },
    },
  });
  root = studio.stateRoot;
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "settings.json"), "{}\n");
  expect(await studio.run(["setup"])).toMatchObject({
    causeCode: "SUCCESS_COMPLETED",
    data: { written: ["made-up-colour"] },
  });
  expect(storedSettings(root)).toEqual({
    "made-up-other": "kept",
    "made-up-colour": "red",
  });
});

test("a user Settings file that turns unreadable before the write refuses the write with its cause", async () => {
  let root = "";
  const studio = skeleton({
    checks: askingCheck(() => root, [colour.setting]),
    questions: [colour],
    prompt: {
      terminal: true,
      ask: () => {
        writeFileSync(join(root, "settings.json"), "[]\n");
        return Promise.resolve("red");
      },
    },
  });
  root = studio.stateRoot;
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "settings.json"), "{}\n");
  const result = await studio.run(["setup"]);
  expect(result).toMatchObject({
    causeCode: "DOMAIN_STATE_UNREADABLE",
    exitCode: 3,
    transactionState: "unchanged",
  });
  expect(result.message).toContain("cannot be read as a JSON object");
  expect(readFileSync(join(root, "settings.json"), "utf8")).toBe("[]\n");
});

test("with unanswered Questions, the plan says Setup needs those values first and runs the listed Fixes only after they are given", async () => {
  let root = "";
  const turboOutOfStep = new Map([
    ...installedAsLocked,
    ["turbo", "made-up/node_modules/.bun/turbo@2.10.0/node_modules/turbo"],
  ]);
  const asking = askingCheck(() => root, [colour.setting, size.setting])();
  const studio = skeleton({
    checks: () => [
      ...localChecks(new FakeCheckout({ installed: turboOutOfStep }), () =>
        Promise.reject(new Error("the plan runs no Fix")),
      ),
      ...asking.map((check) => ({
        ...check,
        id: "keep.folder.ready" as const,
      })),
    ],
    questions: [colour, size],
  });
  root = studio.stateRoot;
  const plan = await studio.run(["setup", "plan"]);
  expect(plan.data).toMatchObject({
    fixes: [{ id: "packages.locked" }],
    questions: [{ setting: "made-up-colour" }, { setting: "made-up-size" }],
  });
  expect(plan.message).toBe(
    "Plan: Setup needs 2 values first: --made-up-colour, --made-up-size. Only after they are given would it run packages.locked: bun install --frozen-lockfile.",
  );
});

test("a flag equal to the stored value still wins when another writer changes that Setting before the write", async () => {
  let root = "";
  const studio = skeleton({
    checks: askingCheck(() => root, [colour.setting, size.setting]),
    questions: [colour, size],
    prompt: {
      terminal: true,
      ask: () => {
        writeFileSync(
          join(root, "settings.json"),
          '{ "made-up-colour": "blue", "made-up-other": "kept" }\n',
        );
        return Promise.resolve("small");
      },
    },
  });
  root = studio.stateRoot;
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "settings.json"), '{ "made-up-colour": "red" }\n');
  expect(await studio.run(["setup", "--made-up-colour", "red"])).toMatchObject({
    causeCode: "SUCCESS_COMPLETED",
    data: { written: ["made-up-colour", "made-up-size"] },
  });
  expect(storedSettings(root)).toEqual({
    "made-up-colour": "red",
    "made-up-other": "kept",
    "made-up-size": "small",
  });
});

test("a Setting is read and written in one turn, so another writer in this process cannot come between", () => {
  const root = join(testFolder("setup-settings-"), "state");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "settings.json"), '{ "made-up-other": "kept" }\n');
  const saving = writeMissingSetting(root, {
    setting: "keep-folder",
    value: "made-up-folder",
  });
  expect(storedSettings(root)).toEqual({
    "made-up-other": "kept",
    "keep-folder": "made-up-folder",
  });
  expect(saving).toEqual({ kind: "saved", setting: "keep-folder" });
});

test("a user Settings file that cannot be written gives the kernel's reason", () => {
  const stateRoot = testFolder("read-only-settings-");
  chmodSync(stateRoot, 0o500);
  const save = writeMissingSetting(stateRoot, {
    setting: "keep-folder",
    value: "made-up-folder",
  });
  expect(save).toMatchObject({ kind: "unconfirmed" });
  expect(JSON.stringify(save)).toContain("EACCES");
  expect(JSON.stringify(save)).not.toContain("(failed)");
});
