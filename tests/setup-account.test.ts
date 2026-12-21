import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setupChecksFrom } from "../src/commands/doctor-wiring.ts";
import { driveKeepChecksFor } from "../src/commands/keep-wiring.ts";
import { studioSignInChecksFor } from "../src/commands/studio-wiring.ts";
import { localChecks } from "../src/doctor/local.ts";
import {
  keepAccountQuestion,
  studioAccountQuestion,
} from "../src/settings/rules.ts";
import { FakeCheckout, pinnedBun } from "./support/fakes/checkout.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";
import { foundAt } from "./support/program-ready.ts";

function freshMac(settings?: string) {
  const studio = skeleton({
    questions: [studioAccountQuestion, keepAccountQuestion],
    checks: (inspect, files) =>
      setupChecksFrom(
        studioSignInChecksFor(studio.stateRoot, foundAt(null)),
        driveKeepChecksFor(studio.stateRoot, foundAt(null)),
      )(inspect, files),
  });
  if (settings !== undefined) {
    mkdirSync(studio.stateRoot, { recursive: true });
    writeFileSync(join(studio.stateRoot, "settings.json"), settings);
  }
  const stored = (): unknown => {
    const path = join(studio.stateRoot, "settings.json");
    return existsSync(path)
      ? JSON.parse(readFileSync(path, "utf8"))
      : undefined;
  };
  return { studio, stored };
}

describe("the two account values", () => {
  test("a fresh Mac gets one stop that lists both, each with its question, what is allowed and its flag", async () => {
    const { studio, stored } = freshMac();
    const result = await studio.run(["setup"]);
    expect(result).toMatchObject({
      causeCode: "DOMAIN_SETUP_INPUT_NEEDED",
      exitCode: 3,
      data: {
        missing: [
          {
            setting: "studio-account",
            question: "Which Google account owns your NotebookLM Notebooks?",
            allowed: "one Google account's email address",
            flag: "--studio-account",
            cause: "not set",
          },
          {
            setting: "keep-account",
            question: "Which Google account should own the Keep folder?",
            allowed: "one Google account's email address",
            flag: "--keep-account",
            cause: "not set",
          },
        ],
      },
    });
    expect(stored()).toBeUndefined();
  });

  test("both flags are written to the user Settings file, and no output names either account", async () => {
    const { studio, stored } = freshMac();
    await studio.run([
      "setup",
      "--studio-account",
      "studio@example.com",
      "--keep-account",
      "keep@example.com",
    ]);
    expect(stored()).toEqual({
      "keep-account": "keep@example.com",
      "studio-account": "studio@example.com",
    });
    expect(studio.outputs.join("")).not.toContain("example.com");
  });

  test.each([
    ["no at sign", "janedoe.example.com"],
    ["two addresses", "janedoe@example.com,other@example.com "],
    ["no domain", "janedoe@example"],
  ])(
    "a flag with %s is refused before anything is written, and its words are not printed",
    async (_label, value) => {
      const { studio, stored } = freshMac(
        '{ "keep-account": "keep@example.com" }',
      );
      const result = await studio.run(["setup", "--studio-account", value]);
      expect(result).toMatchObject({
        causeCode: "DOMAIN_SETUP_INPUT_NEEDED",
        data: {
          missing: [
            {
              flag: "--studio-account",
              cause: "it is not one email address",
            },
          ],
        },
      });
      expect(stored()).toEqual({ "keep-account": "keep@example.com" });
      expect(studio.outputs.join("")).not.toContain("janedoe");
    },
  );
});

test("the Studio's and Keep's first Setup checks wait on the pinned tools when both are checked, as Setup's order says", async () => {
  const studio = skeleton({
    checks: (inspect, files) =>
      setupChecksFrom(
        () => localChecks(new FakeCheckout({ tools: pinnedBun(false) })),
        studioSignInChecksFor(testFolder("setup-order-"), foundAt(null)),
        driveKeepChecksFor(testFolder("setup-order-"), foundAt(null)),
      )(inspect, files),
  });
  expect((await studio.run(["doctor"])).data).toMatchObject({
    checks: [
      { id: "tools.pinned", status: "fail" },
      { id: "packages.locked", cause: "waiting on: tools.pinned" },
      { id: "studio.signed-in", cause: "waiting on: tools.pinned" },
      { id: "keep.client.present", cause: "waiting on: tools.pinned" },
      {
        id: "keep.account.signed-in",
        cause: "waiting on: keep.client.present",
      },
      {
        id: "keep.folder.ready",
        cause: "waiting on: keep.account.signed-in",
      },
    ],
  });
});
