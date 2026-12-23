import { expect, test } from "bun:test";
import { chmodSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Check, FixEnding } from "../src/doctor/rules.ts";
import { skeleton } from "./support/skeleton.ts";

function lockJournal(stateRoot: string): void {
  const operations = join(stateRoot, "journal", "operations");
  const [operation] = readdirSync(operations);
  chmodSync(join(operations, operation ?? "", "events"), 0o400);
}

const ended: FixEnding = { kind: "ended", exitCode: 0, said: "" };

function mac(act: {
  readonly underLock?: (stateRoot: string) => void;
  readonly fix?: (stateRoot: string) => void;
  readonly ending?: FixEnding;
}) {
  const ran: string[] = [];
  let looks = 0;
  const studio = skeleton({
    checks: (): readonly Check[] => {
      looks += 1;
      if (looks === 2) act.underLock?.(studio.stateRoot);
      return [
        {
          id: "packages.locked",
          requires: [],
          fix: {
            program: "made-up fix",
            person: false,
            run: async (): Promise<FixEnding> => {
              ran.push("made-up fix");
              act.fix?.(studio.stateRoot);
              return await Promise.resolve(act.ending ?? ended);
            },
          },
          look: () =>
            Promise.resolve({
              status: "fail",
              cause: "made-up packages",
              repair: { applicability: "setup", action: "Run setup" },
            }),
        },
      ];
    },
  });
  return { studio, ran };
}

const throwing = (message: string) => () => {
  throw new Error(message);
};

test("a Fix that never started, because Setup could not write its own record, is not listed as run, and the reason is named", async () => {
  const { studio, ran } = mac({ underLock: lockJournal });
  const result = await studio.run(["setup"]);
  expect(result).toMatchObject({
    causeCode: "DOMAIN_CHANGE_UNCONFIRMED",
    effects: { completed: [], uncertain: [] },
  });
  expect(ran).toEqual([]);
  expect(result.message).toContain("Setup ran no fix.");
  expect(result.message).toMatch(
    /Setup could not write its record of this run \(.*EACCES.*\), so it stopped early\./,
  );
});

test("a Fix whose work throws is listed as run, unconfirmed, with the reason and no account", async () => {
  const { studio } = mac({
    fix: throwing("made-up crash for someone@example.com"),
  });
  const result = await studio.run(["setup"]);
  expect(result).toMatchObject({
    causeCode: "DOMAIN_CHANGE_UNCONFIRMED",
    effects: { uncertain: ["packages.locked"] },
  });
  expect(result.message).toContain(
    "Setup ran packages.locked. Setup stopped early: made-up crash for <an account>.",
  );
  expect(studio.outputs.join("")).not.toContain("example.com");
});

test("work that stops before its first Fix changed nothing, lists no Fix and names the reason", async () => {
  const { studio, ran } = mac({ underLock: throwing("made-up look crash") });
  const result = await studio.run(["setup"]);
  expect(result).toMatchObject({
    causeCode: "DOMAIN_STEP_FAILED",
    transactionState: "unchanged",
    exitCode: 3,
    repairAction:
      "Do what the message names, then run agent-content-studio setup again. If you cannot repair it, report it as a fault in agent-content-studio.",
  });
  expect(ran).toEqual([]);
  expect(result.message).toContain(
    "Setup ran no fix. Setup stopped early: made-up look crash.",
  );
});

test("a Fix that ran before Setup lost its own record stays listed as run, with the reason", async () => {
  const { studio } = mac({ fix: lockJournal });
  const result = await studio.run(["setup"]);
  expect(result).toMatchObject({
    causeCode: "DOMAIN_CHANGE_PARTIAL",
    effects: { completed: ["packages.locked"] },
  });
  expect(result.message).toContain("Setup ran packages.locked.");
  expect(result.message).toContain("Setup could not write its record");
});

test("a Fix that throws while Setup also loses its own record shows both reasons, each once", async () => {
  const { studio } = mac({
    fix: (stateRoot) => {
      lockJournal(stateRoot);
      throw new Error("made-up crash");
    },
  });
  const { message } = await studio.run(["setup"]);
  expect(message).toContain("Setup stopped early: made-up crash.");
  expect(message.match(/EACCES/g)).toHaveLength(1);
  expect(message).toContain("Setup could not write its record of this run");
});

test("a lost record alone is one reason, not two", async () => {
  const { studio } = mac({ underLock: lockJournal });
  const { message } = await studio.run(["setup"]);
  expect(message).not.toContain("Setup stopped early");
  expect(message.match(/EACCES/g)).toHaveLength(1);
});

test("a saved Setting is reported as saved when its note cannot be removed, with the note's file named", async () => {
  const { studio } = mac({
    ending: {
      kind: "setting",
      setting: "keep-folder",
      value: "made-up-keep-folder-01",
      saved: () => ({ kind: "stuck", said: "Delete made-up-note." }),
    },
  });
  const result = await studio.run(["setup"]);
  expect(result).toMatchObject({ causeCode: "DOMAIN_SETUP_UNFINISHED" });
  expect(result.message).toContain(
    "Setup ran packages.locked and wrote keep-folder. Delete made-up-note.",
  );
});

test("work that stops before its first Fix while Setup also loses its own record shows both reasons", async () => {
  const { studio } = mac({
    underLock: (stateRoot) => {
      lockJournal(stateRoot);
      throw new Error("made-up look crash");
    },
  });
  const result = await studio.run(["setup"]);
  expect(result).toMatchObject({ causeCode: "DOMAIN_CHANGE_UNCONFIRMED" });
  expect(result.message).toContain("Setup stopped early: made-up look crash.");
  expect(result.message).toContain("Setup could not write its record");
});
