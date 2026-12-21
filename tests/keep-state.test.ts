import { expect, test } from "bun:test";
import { join } from "node:path";
import { keepStateFor } from "../src/commands/keep-state.ts";
import { keepAccount } from "./support/fakes/keep-checks-gog.ts";
import { endingFrom, ranKeepFix } from "./support/keep-fix.ts";
import { testFolder } from "./support/test-folder.ts";

test("only one claim to ask Drive for the Keep folder wins; the other is told it was taken", () => {
  const stateRoot = join(testFolder("keep-state-"), "state");
  const first = keepStateFor(stateRoot, keepAccount);
  const second = keepStateFor(stateRoot, keepAccount);
  expect(first.ask()).toBe("claimed");
  expect(second.ask()).toBe("taken");
  first.saved();
  expect(second.ask()).toBe("claimed");
});

test("a Fix that loses the claim makes no folder and stops for the person", async () => {
  const { ending, asked } = await ranKeepFix(
    "keep.folder.ready",
    [endingFrom("folder-search-none")],
    {
      folderState: () => ({
        asked: () => false,
        ask: () => "taken",
        saved: () => undefined,
      }),
    },
  );
  expect(ending).toMatchObject({ kind: "person" });
  expect(JSON.stringify(ending)).toContain("Another Setup is asking Drive");
  expect(asked.filter((call) => call.includes("mkdir"))).toEqual([]);
});
