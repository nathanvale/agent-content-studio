import { expect, test } from "bun:test";
import { programFind } from "../src/commands/program-find.ts";
import { programStart } from "../src/commands/program-start.ts";
import { testFolder } from "./support/test-folder.ts";

const nothingRuns = () => Promise.reject(new Error("no program runs here"));

test("a program on PATH is found there, without asking mise", async () => {
  const found = await programFind(
    testFolder("program-find-"),
    null,
    "sh",
  )(nothingRuns);
  expect(found).toEqual({ kind: "found", path: Bun.which("sh") ?? "" });
});

test("a program that is neither on PATH nor known to a missing mise is not found", async () => {
  expect(
    await programFind(
      testFolder("program-find-"),
      null,
      "made-up-tool-not-installed",
    )(nothingRuns),
  ).toEqual({ kind: "not-found" });
});

test.each([
  [
    "is not installed",
    { kind: "not-found" },
    { cause: "gog is not installed.", repair: "Install gog." },
  ],
  [
    "may be known to a mise that cannot say",
    { kind: "could-not-tell", cause: "made-up mise trouble" },
    {
      cause: "made-up mise trouble.",
      repair: "Repair what that names, or install gog.",
    },
  ],
  [
    "is there but does not start",
    { kind: "found", path: "/made-up/gog" },
    {
      cause: "gog did not start: EACCES: made-up",
      repair: "Repair what that names.",
    },
  ],
] as const)(
  "a program that %s never started, with its cause and repair",
  async (_label, found, said) => {
    const start = programStart({
      name: "gog",
      find: () => Promise.resolve(found),
    });
    const ending = await start(
      () =>
        Promise.resolve({
          kind: "not-started",
          program: "gog",
          code: "EACCES",
          message: "EACCES: made-up",
        }),
      [],
      { timeoutMilliseconds: 1000 },
    );
    expect(ending).toEqual({ kind: "not-started", ...said });
  },
);
