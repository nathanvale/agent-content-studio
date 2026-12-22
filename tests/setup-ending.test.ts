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

function mac(act: {
  readonly underLock?: (stateRoot: string) => void;
  readonly fix?: (stateRoot: string) => void;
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
              return await Promise.resolve({
                kind: "ended",
                exitCode: 0,
                said: "",
              });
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
    causeCode: "DOMAIN_STATE_UNAVAILABLE",
    transactionState: "unchanged",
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
