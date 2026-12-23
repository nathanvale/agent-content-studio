import { describe, expect, test } from "bun:test";
import { dlopen } from "bun:ffi";
import { closeSync, mkdirSync, openSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { coordinationCause } from "../src/commands/preflight.ts";
import type { Check } from "../src/doctor/rules.ts";
import { makePreview, skeleton } from "./support/skeleton.ts";

type Harness = ReturnType<typeof skeleton>;

const waitAndRerun =
  "Another command holds a lock this command needs for a moment. Wait a moment, then run this command again.";

function holdLocks(studio: Harness): () => void {
  const folder = join(studio.stateRoot, "journal", "coordination");
  const locks = readdirSync(folder).filter((name) => name.startsWith("k-"));
  expect(locks.length).toBeGreaterThan(0);
  const library = dlopen(
    process.platform === "darwin" ? "libSystem.B.dylib" : "libc.so.6",
    { flock: { args: ["i32", "i32"], returns: "i32" } },
  );
  const exclusiveWithoutWaiting = 6;
  const held = locks.map((name) => {
    const file = openSync(join(folder, name), "r+");
    expect(library.symbols.flock(file, exclusiveWithoutWaiting)).toBe(0);
    return file;
  });
  return () => {
    for (const file of held) closeSync(file);
    library.close();
  };
}

function failingCheck(): Check {
  return {
    id: "studio.signed-in",
    requires: [],
    fix: {
      program: "made-up fix",
      person: false,
      run: () => Promise.resolve({ kind: "ended", exitCode: 0, said: "" }),
    },
    look: () =>
      Promise.resolve({
        status: "fail",
        cause: "made-up check is not done.",
        repair: { applicability: "setup", action: "Run setup" },
      }),
  };
}

describe("each kernel refusal keeps its own cause", () => {
  test.each([
    [
      { kind: "held-lock", operationId: "op-made-up" },
      {
        causeCode: "DOMAIN_CHANGE_HELD",
        message:
          "Change op-made-up holds a lock this command needs. Wait for it to end, then run this command again.",
      },
    ],
    [
      { kind: "busy" },
      { causeCode: "DOMAIN_CHANGE_HELD", message: waitAndRerun },
    ],
    [
      { kind: "unresolved-case", operationId: "op-made-up" },
      {
        causeCode: "DOMAIN_RUN_UNRESOLVED",
        message:
          "Change op-made-up never finished, and this command cannot resume it.",
      },
    ],
    [
      {
        kind: "unresolved-case",
        operationId: "op-made-up",
        notStarted: [
          { effect: "keep.copy", program: "made-up-program", code: "ENOENT" },
          { effect: "record.final", program: "other-program", code: "EACCES" },
        ],
        repairAction: "Inspect the made-up case.",
      },
      {
        causeCode: "DOMAIN_RUN_UNRESOLVED",
        message:
          "Change op-made-up never finished, and this command cannot resume it. Program made-up-program could not start for keep.copy (ENOENT). Program other-program could not start for record.final (EACCES). Inspect the made-up case.",
      },
    ],
    [
      {
        kind: "unavailable",
        reason: "made-up-reason",
        detail: "made-up detail",
        repairAction: "Move the made-up folder.",
      },
      {
        causeCode: "DOMAIN_STATE_UNAVAILABLE",
        message:
          "The state folder cannot take a change: made-up-reason (made-up detail). Move the made-up folder.",
      },
    ],
    [
      { kind: "unavailable", reason: "made-up-reason" },
      {
        causeCode: "DOMAIN_STATE_UNAVAILABLE",
        message: "The state folder cannot take a change: made-up-reason.",
      },
    ],
    [
      { kind: "denied" },
      {
        causeCode: "DOMAIN_STATE_UNAVAILABLE",
        message:
          "The kernel answered denied, and this command asks for no approval. Report it as a fault in agent-content-studio.",
      },
    ],
  ] as const)("%o", (refusal, expected) => {
    expect(coordinationCause(refusal)).toEqual(expected);
  });
});

describe("a command that meets a kernel refusal says what the kernel said", () => {
  test("make on a lock another command holds for a moment says to wait and run again, not to repair the state folder", async () => {
    const studio = skeleton();
    await makePreview(studio, "run-busy");
    const argv = [
      "artifact",
      "make",
      "--source",
      studio.note,
      "--run",
      "run-busy",
    ];
    const release = holdLocks(studio);
    try {
      expect(await studio.run(argv)).toMatchObject({
        causeCode: "DOMAIN_CHANGE_HELD",
        transactionState: "unchanged",
        message: `Nothing was made for Run run-busy. ${waitAndRerun}`,
        repairAction:
          "Wait for that change to end, then run this command again.",
      });
    } finally {
      release();
    }
    expect(await studio.run(argv)).toMatchObject({
      causeCode: "SUCCESS_COMPLETED",
    });
  });

  test("make, promote, publish and setup name the reason and detail of a journal that cannot be used", async () => {
    const studio = skeleton({ checks: () => [failingCheck()] });
    const final = await makePreview(studio, "run-final");
    await studio.run(["artifact", "promote", final]);
    const preview = await makePreview(studio, "run-preview");
    mkdirSync(join(studio.stateRoot, "journal", "operations", "made-up"));
    const said =
      "The state folder cannot take a change: store-corrupt (unexpected folder in journal: made-up).";
    const make = [
      "artifact",
      "make",
      "--source",
      studio.note,
      "--run",
      "run-new",
    ];
    for (const [argv, nothing] of [
      [make, "Nothing was made for Run run-new."],
      [
        ["artifact", "promote", preview],
        `Nothing was promoted for ${preview}.`,
      ],
      [
        ["episode", "publish", final, "--feed", "test"],
        `Nothing was published for test/${final}.`,
      ],
      [["setup"], "Setup changed nothing."],
    ] as const)
      expect(await studio.run(argv)).toMatchObject({
        causeCode: "DOMAIN_STATE_UNAVAILABLE",
        transactionState: "unchanged",
        message: `${nothing} ${said}`,
      });
  });
});
