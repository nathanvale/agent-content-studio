import { expect, test } from "bun:test";
import { RunKey } from "../src/artifact/rules.ts";
import { endChangeRepair } from "../src/commands/meme-remove-change.ts";

test("an earlier change whose history cannot be read names no Run, and says how to repair it", async () => {
  const target = RunKey.parse("run-made-up");
  if (!target.ok) throw new Error(target.cause);
  const text = await endChangeRepair(
    {
      report: () => ({
        ok: true,
        unfinished: [
          {
            operationId: "made-up-operation",
            commandIdentity: "agent-content-studio.meme-make",
          },
        ],
      }),
      history: () => Promise.resolve({ ok: false, reason: "unreadable" }),
    },
    { kind: "unresolved-case", operationId: "made-up-operation" },
    target.value,
    false,
  );
  expect(text).not.toContain("meme make for run-made-up");
  expect(text).toContain("run state report again");
  expect(text).toContain("meme remove plan run-made-up");
});
