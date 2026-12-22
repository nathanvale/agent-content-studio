import { expect, test } from "bun:test";
import { programFind } from "../src/commands/program-find.ts";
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
