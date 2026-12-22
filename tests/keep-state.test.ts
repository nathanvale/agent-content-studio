import { expect, test } from "bun:test";
import { chmodSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { writeRootedFile } from "agent-cli-kernel/rooted-file";
import { keepStateFor } from "../src/commands/keep-state.ts";
import { keepAccount } from "./support/fakes/keep-checks-gog.ts";
import { endingFrom, folderStateWith, ranKeepFix } from "./support/keep-fix.ts";
import { testFolder } from "./support/test-folder.ts";

test("only one claim to ask Drive for the Keep folder wins; the other is told it was taken", () => {
  const stateRoot = join(testFolder("keep-state-"), "state");
  const first = keepStateFor(stateRoot, keepAccount);
  const second = keepStateFor(stateRoot, keepAccount);
  expect(first.ask()).toBe("claimed");
  expect(second.ask()).toBe("taken");
  first.release();
  expect(second.ask()).toBe("claimed");
});

function withMode<T>(path: string, mode: number, act: () => T): T {
  chmodSync(path, mode);
  try {
    return act();
  } finally {
    chmodSync(path, 0o700);
  }
}

function unconfirmedWrite(leaves: (root: string) => void) {
  return (...claim: Parameters<typeof writeRootedFile>) => {
    expect(writeRootedFile(...claim).kind).toBe("written");
    leaves(claim[0]);
    return {
      kind: "unconfirmed",
      path: claim[1],
      step: "folder-sync",
      message: "made-up folder sync failure",
    } as const;
  };
}

test("each account has its own file, named without the account", () => {
  const stateRoot = join(testFolder("keep-state-"), "state");
  const states = [keepAccount, "other@example.com"].map((account) =>
    keepStateFor(stateRoot, account),
  );
  for (const state of states) state.ask();
  expect(readdirSync(stateRoot).toSorted()).toEqual(
    states.map(({ file }) => file).toSorted(),
  );
  for (const { file } of states)
    expect(file).toMatch(/^keep-folder-asked-[0-9a-f]{16}$/);
});

test("a claim that was written but not confirmed is removed, so the next Setup is not told it asked Drive", () => {
  const stateRoot = join(testFolder("keep-state-"), "state");
  const state = keepStateFor(
    stateRoot,
    keepAccount,
    unconfirmedWrite(() => undefined),
  );
  expect(state.ask()).toBe("failed");
  expect(readdirSync(stateRoot)).toEqual([]);
  expect(state.asked()).toEqual({ kind: "not-asked" });
});

test("an unconfirmed claim that cannot be removed is reported as left behind", () => {
  const stateRoot = join(testFolder("keep-state-"), "state");
  const state = keepStateFor(
    stateRoot,
    keepAccount,
    unconfirmedWrite((root) => {
      chmodSync(root, 0o500);
    }),
  );
  const claim = state.ask();
  chmodSync(stateRoot, 0o700);
  expect(claim).toBe("left-behind");
  expect(readdirSync(stateRoot)).toHaveLength(1);
});

test("a claim that cannot be read is unreadable with its reason, never not asked", () => {
  const stateRoot = join(testFolder("keep-state-"), "state");
  const state = keepStateFor(stateRoot, keepAccount);
  expect(state.ask()).toBe("claimed");
  expect(state.asked()).toEqual({ kind: "asked" });
  const [note] = readdirSync(stateRoot);
  expect(
    withMode(join(stateRoot, note ?? ""), 0o000, () => state.asked()),
  ).toEqual({ kind: "unreadable", cause: "EACCES" });
});

test("a released claim is gone; one that cannot be removed is stuck and stays", () => {
  const stateRoot = join(testFolder("keep-state-"), "state");
  const state = keepStateFor(stateRoot, keepAccount);
  state.ask();
  expect(withMode(stateRoot, 0o500, () => state.release())).toEqual({
    kind: "stuck",
    cause: "EACCES",
  });
  expect(readdirSync(stateRoot)).toHaveLength(1);
  expect(state.release()).toEqual({ kind: "released" });
  expect(readdirSync(stateRoot)).toEqual([]);
});

test("a Fix that loses the claim makes no folder and stops for the person", async () => {
  const { ending, asked } = await ranKeepFix(
    "keep.folder.ready",
    [endingFrom("folder-search-none")],
    { folderState: folderStateWith({ ask: () => "taken" }) },
  );
  expect(ending).toMatchObject({ kind: "person" });
  expect(JSON.stringify(ending)).toContain("Another Setup is asking Drive");
  expect(asked.filter((call) => call.includes("mkdir"))).toEqual([]);
});
