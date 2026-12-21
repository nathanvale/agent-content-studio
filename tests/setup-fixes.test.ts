import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
  Check,
  CheckReport,
  Fix,
  FixEnding,
} from "../src/doctor/rules.ts";
import { skeleton } from "./support/skeleton.ts";

const pass: CheckReport = {
  status: "pass",
  cause: "made-up pass",
  repair: null,
};

const ended: FixEnding = { kind: "ended", exitCode: 0, said: "" };

type Step = {
  readonly id: Check["id"];
  readonly requires?: Check["requires"];
  readonly person?: boolean;
  readonly ending?: FixEnding;
  readonly fixes?: boolean;
};

function mac(steps: readonly Step[]) {
  const log: string[] = [];
  const passing = new Set<string>();
  const fixOf = (step: Step): Fix => ({
    program: `made-up fix ${step.id}`,
    person: step.person === true,
    run: () => {
      log.push(`fix ${step.id}`);
      if (step.fixes !== false) passing.add(step.id);
      return Promise.resolve(step.ending ?? ended);
    },
  });
  const studio = skeleton({
    checks: () => [
      ...steps.map(
        (step): Check => ({
          id: step.id,
          requires: step.requires ?? [],
          fix: fixOf(step),
          look: () => {
            log.push(`look ${step.id}`);
            return Promise.resolve(
              passing.has(step.id)
                ? pass
                : {
                    status: "fail",
                    cause: `made-up ${step.id} is not done.`,
                    repair: {
                      applicability: "setup",
                      action: "Run agent-content-studio setup",
                    },
                  },
            );
          },
        }),
      ),
    ],
  });
  const fixes = () => log.filter((line) => line.startsWith("fix "));
  return { studio, log, fixes };
}

const signIns: readonly Step[] = [
  { id: "studio.signed-in", person: true },
  { id: "keep.account.signed-in", person: true },
];

const abandoned: FixEnding = {
  kind: "person",
  said: "Nobody finished the made-up sign-in.",
  signIns: "stop",
};

describe("setup runs one Fix, then looks again", () => {
  test("two failing Setup checks that need nothing from each other are fixed one at a time, with a look once the lock is held and after each", async () => {
    const { studio, log } = mac(signIns);
    expect(await studio.run(["setup"])).toMatchObject({
      causeCode: "SUCCESS_COMPLETED",
      data: { fixed: ["studio.signed-in", "keep.account.signed-in"] },
    });
    const looks = ["look studio.signed-in", "look keep.account.signed-in"];
    expect(log).toEqual([
      ...looks,
      ...looks,
      "fix studio.signed-in",
      ...looks,
      "fix keep.account.signed-in",
      ...looks,
    ]);
  });
});

describe("a Fix that needs the person", () => {
  test("--no-input starts no sign-in, lists every one, and still runs the Fixes that need nobody", async () => {
    const { studio, fixes } = mac([
      ...signIns,
      { id: "keep.folder.ready", person: false },
    ]);
    const result = await studio.run(["setup", "--no-input"]);
    expect(result).toMatchObject({
      causeCode: "DOMAIN_SETUP_UNFINISHED",
      exitCode: 3,
      effects: { completed: ["keep.folder.ready"] },
    });
    expect(result.message).toContain(
      "With --no-input Setup starts no sign-in: studio.signed-in, keep.account.signed-in.",
    );
    expect(fixes()).toEqual(["fix keep.folder.ready"]);
  });

  test("--no-input with only sign-ins left changes nothing and exits 3", async () => {
    const { studio, fixes } = mac(signIns);
    const result = await studio.run(["setup", "--no-input"]);
    expect(result).toMatchObject({
      causeCode: "DOMAIN_SETUP_CHECK_FAILED",
      exitCode: 3,
      transactionState: "unchanged",
    });
    expect(result.message).toContain(
      "With --no-input Setup starts no sign-in: studio.signed-in, keep.account.signed-in.",
    );
    expect(fixes()).toEqual([]);
  });

  test("a sign-in nobody finished stops the later sign-ins, not the Fixes that need nobody", async () => {
    const { studio, fixes } = mac([
      {
        id: "studio.signed-in",
        person: true,
        ending: abandoned,
        fixes: false,
      },
      { id: "keep.account.signed-in", person: true },
      { id: "keep.folder.ready" },
    ]);
    const result = await studio.run(["setup"]);
    expect(result).toMatchObject({
      causeCode: "DOMAIN_SETUP_UNFINISHED",
      exitCode: 3,
      effects: {
        completed: ["keep.folder.ready", "studio.signed-in"],
        uncertain: [],
      },
    });
    expect(result.message).toContain("Nobody finished the made-up sign-in.");
    expect(result.message).toContain(
      "Setup starts no more sign-ins in this run: studio.signed-in, keep.account.signed-in.",
    );
    expect(fixes()).toEqual(["fix studio.signed-in", "fix keep.folder.ready"]);
  });

  test("a sign-in that ended with something for the person to do lets the next sign-in start", async () => {
    const { studio, fixes } = mac([
      {
        id: "studio.signed-in",
        person: true,
        ending: { ...abandoned, signIns: "go-on" },
        fixes: false,
      },
      { id: "keep.account.signed-in", person: true },
    ]);
    const result = await studio.run(["setup"]);
    expect(result).toMatchObject({ causeCode: "DOMAIN_SETUP_UNFINISHED" });
    expect(result.message).toContain("Nobody finished the made-up sign-in.");
    expect(fixes()).toEqual([
      "fix studio.signed-in",
      "fix keep.account.signed-in",
    ]);
  });
});

describe("setup plan", () => {
  test("lists every step, marks the ones that need the person, names the ones that wait, and starts none", async () => {
    const { studio, fixes } = mac([
      { id: "studio.signed-in", person: true },
      { id: "keep.account.signed-in", person: true },
      {
        id: "keep.folder.ready",
        requires: ["keep.account.signed-in"],
      },
    ]);
    const plan = await studio.run(["setup", "plan"]);
    expect(plan).toMatchObject({
      exitCode: 0,
      transactionState: "unchanged",
      data: {
        fixes: [
          {
            id: "studio.signed-in",
            program: "made-up fix studio.signed-in",
            person: true,
          },
          { id: "keep.account.signed-in", person: true },
        ],
        later: [
          {
            id: "keep.folder.ready",
            program: "made-up fix keep.folder.ready",
            person: false,
          },
        ],
      },
    });
    expect(plan.message).toBe(
      "Plan: Setup would run studio.signed-in: made-up fix studio.signed-in (needs the person), keep.account.signed-in: made-up fix keep.account.signed-in (needs the person). Later, once what each waits on passes: keep.folder.ready: made-up fix keep.folder.ready.",
    );
    expect(fixes()).toEqual([]);
    expect(existsSync(join(studio.stateRoot, "settings.json"))).toBe(false);
  });

  test("a step that waits on a person repair is listed as later too", async () => {
    const { studio } = mac([
      { id: "keep.account.signed-in", requires: [], person: true },
    ]);
    const waiting = skeleton({
      checks: () => [
        {
          id: "keep.client.present",
          requires: [],
          look: () =>
            Promise.resolve({
              status: "fail",
              cause: "made-up client missing",
              repair: { applicability: "person", action: "Make one" },
            }),
        },
        {
          id: "keep.account.signed-in",
          requires: ["keep.client.present"],
          fix: {
            program: "made-up sign-in",
            person: true,
            run: () => Promise.resolve(ended),
          },
          look: () => Promise.resolve(pass),
        },
      ],
    });
    expect((await studio.run(["setup", "plan"])).data).toMatchObject({
      later: [],
    });
    expect((await waiting.run(["setup", "plan"])).data).toMatchObject({
      fixes: [],
      person: [{ id: "keep.client.present" }],
      later: [{ id: "keep.account.signed-in", person: true }],
    });
  });
});

describe("a Fix that ends with a Setting to save", () => {
  const made: Step = {
    id: "keep.folder.ready",
    ending: {
      kind: "setting",
      setting: "keep-folder",
      value: "made-up-folder-from-setup",
    },
  };
  const settingsOf = (root: string): unknown =>
    JSON.parse(readFileSync(join(root, "settings.json"), "utf8"));

  test("writes it beside the Settings already there, and says which one it wrote without its value", async () => {
    const { studio } = mac([made]);
    mkdirSync(studio.stateRoot, { recursive: true });
    writeFileSync(
      join(studio.stateRoot, "settings.json"),
      '{ "made-up-other": "kept" }\n',
    );
    const result = await studio.run(["setup"]);
    expect(result).toMatchObject({
      causeCode: "SUCCESS_COMPLETED",
      data: { fixed: ["keep.folder.ready"], written: ["keep-folder"] },
      effects: { completed: ["keep.folder.ready"] },
    });
    expect(settingsOf(studio.stateRoot)).toEqual({
      "made-up-other": "kept",
      "keep-folder": "made-up-folder-from-setup",
    });
    expect(studio.outputs.join("")).not.toContain("made-up-folder-from-setup");
  });

  test("never replaces a Setting that is already set", async () => {
    const { studio } = mac([made]);
    mkdirSync(studio.stateRoot, { recursive: true });
    writeFileSync(
      join(studio.stateRoot, "settings.json"),
      '{ "keep-folder": "made-up-folder-already" }\n',
    );
    const result = await studio.run(["setup"]);
    expect(result).toMatchObject({ data: { written: [] } });
    expect(result.message).toContain(
      "The keep-folder Setting was already set, so Setup left it alone.",
    );
    expect(settingsOf(studio.stateRoot)).toEqual({
      "keep-folder": "made-up-folder-already",
    });
  });

  test("a user Settings file it cannot read leaves the change unconfirmed and the file untouched", async () => {
    const { studio } = mac([made]);
    mkdirSync(studio.stateRoot, { recursive: true });
    writeFileSync(join(studio.stateRoot, "settings.json"), "[]\n");
    const result = await studio.run(["setup"]);
    expect(result).toMatchObject({
      causeCode: "DOMAIN_CHANGE_UNCONFIRMED",
      effects: { uncertain: ["keep.folder.ready"] },
    });
    expect(result.message).toContain("cannot be read as a JSON object");
    expect(readFileSync(join(studio.stateRoot, "settings.json"), "utf8")).toBe(
      "[]\n",
    );
  });
});
