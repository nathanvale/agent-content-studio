import { describe, expect, test } from "bun:test";
import type { ProgramEnding } from "../src/doctor/rules.ts";
import { studioSignInFix } from "../src/studio/sign-in-fix.ts";
import { profileAccountIn } from "../src/studio/sign-in-text.ts";
import {
  studioAccount,
  studioSignInOutput,
} from "./support/fakes/studio-checks.ts";

describe("only nlm 0.20.3's own no-profile answers let the NotebookLM sign-in start", () => {
  test.each([
    ["No profiles found", studioSignInOutput("profiles-none").stdout],
    [
      "a list without the default profile",
      "Available profiles:\n  work: someone-else@example.com\n",
    ],
  ])("%s reads as none", (_label, stdout) => {
    expect(profileAccountIn(stdout, "default")).toEqual({ kind: "none" });
  });

  test.each([
    ["empty output", ""],
    ["blank lines", "\n  \n"],
    ["words nlm 0.20.3 never prints there", "Something else happened\n"],
    ["a list with no header", "  work: someone-else@example.com\n"],
    ["no profiles followed by more", "No profiles found.\ndefault: x\n"],
  ])("%s is unreadable", (_label, stdout) => {
    expect(profileAccountIn(stdout, "default")).toEqual({
      kind: "unreadable",
    });
  });
});

describe("a saved default profile whose account nlm cannot name", () => {
  test.each([
    ["Unknown", studioSignInOutput("profiles-unknown-account").stdout],
    ["(invalid)", studioSignInOutput("profiles-invalid").stdout],
  ])("%s is a saved sign-in of an unknown account", (_label, stdout) => {
    expect(profileAccountIn(stdout, "default")).toEqual({
      kind: "unknown-account",
    });
  });
});

describe("a probe that did not reach a confirmed end", () => {
  test("is returned at once, and the second probe never starts", async () => {
    const asked: string[] = [];
    const unconfirmed: ProgramEnding = {
      kind: "unconfirmed",
      cause: "made-up cause",
    };
    const fix = studioSignInFix({
      account: { ok: true, value: studioAccount },
      start: (_change, args) => {
        asked.push(args.join(" "));
        return Promise.resolve(unconfirmed);
      },
      now: () => 0,
      limitMilliseconds: 1000,
    });
    expect(
      await fix.run(() => Promise.reject(new Error("no program runs here"))),
    ).toEqual(unconfirmed);
    expect(asked).toEqual(["config get auth.default_profile"]);
  });
});
