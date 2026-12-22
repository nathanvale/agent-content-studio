import { describe, expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BytesQuestion, Question } from "../src/doctor/rules.ts";
import { skeleton } from "./support/skeleton.ts";

const key: BytesQuestion = {
  flag: "made-up-key",
  check: "keep.client.present",
  text: "Which made-up key file should Setup hand over?",
  allowed: "a file that says made-up",
  parse: (bytes) =>
    new TextDecoder().decode(bytes).startsWith("made-up")
      ? { ok: true }
      : { ok: false, cause: "the file does not say made-up" },
};

const owner: Question = {
  setting: "made-up-owner",
  text: "Who owns the made-up key?",
  allowed: "red or blue",
  secret: false,
  parse: (value) =>
    ["red", "blue"].includes(value)
      ? { ok: true, value }
      : { ok: false, cause: "not red or blue" },
};

function handover(options: { readonly present?: boolean } = {}) {
  const looks: string[] = [];
  const handed: string[] = [];
  let present = options.present === true;
  const studio = skeleton({
    files: [key],
    questions: [owner],
    checks: (_inspect, files) => {
      const bytes = files?.get(key.flag);
      return [
        {
          id: "keep.client.present",
          requires: [],
          settings: [],
          ...(bytes === undefined
            ? {}
            : {
                fix: {
                  program: "made-up key hand-over",
                  person: false,
                  run: () => {
                    handed.push(new TextDecoder().decode(bytes));
                    present = true;
                    return Promise.resolve({
                      kind: "ended" as const,
                      exitCode: 0,
                      said: "",
                    });
                  },
                },
              }),
          look: () => {
            looks.push("look");
            return Promise.resolve(
              present
                ? { status: "pass", cause: "made-up key held", repair: null }
                : {
                    status: "fail",
                    cause: "made-up key missing",
                    repair: {
                      applicability: bytes === undefined ? "person" : "setup",
                      action: "Run agent-content-studio setup --made-up-key",
                    },
                  },
            );
          },
        },
      ];
    },
  });
  const file = (name: string, text: string) => {
    const path = join(studio.home, name);
    writeFileSync(path, text);
    return path;
  };
  return { studio, looks, handed, file };
}

const secret = "made-up private words 7c1f";

describe("a file Setup is given by flag", () => {
  test("its bytes reach the Fix, which runs, and Setup prints neither its path nor its words", async () => {
    const { studio, handed, file } = handover();
    const path = file("private-name.json", secret);
    const result = await studio.run(["setup", "--made-up-key", path]);
    expect(result, result.message).toMatchObject({
      causeCode: "SUCCESS_COMPLETED",
      data: { fixed: ["keep.client.present"], written: [] },
    });
    expect(handed).toEqual([secret]);
    const printed = studio.outputs.join("");
    expect(printed).not.toContain("private-name");
    expect(printed).not.toContain("7c1f");
  });

  test("a path relative to the working folder is found", async () => {
    const { studio, handed, file } = handover();
    file("key.json", secret);
    await studio.run(["setup", "--made-up-key", "key.json"]);
    expect(handed).toEqual([secret]);
  });

  test.each([
    {
      label: "missing",
      place: (home: string) => join(home, "nothing-here.json"),
      cause: "no file is at that path",
    },
    {
      label: "on a path that runs through a file",
      place: (home: string) => {
        writeFileSync(join(home, "real.json"), secret);
        return join(home, "real.json", "folder", "key.json");
      },
      cause: "no file is at that path",
    },
    {
      label: "in a folder that does not exist",
      place: (home: string) => join(home, "no-folder", "key.json"),
      cause: "no file is at that path",
    },
    {
      label: "a folder",
      place: (home: string) => {
        mkdirSync(join(home, "a-folder"));
        return join(home, "a-folder");
      },
      cause: "it is not a regular file of at most 64 KiB (not-regular)",
    },
    {
      label: "a link",
      place: (home: string) => {
        writeFileSync(join(home, "real.json"), secret);
        symlinkSync(join(home, "real.json"), join(home, "link.json"));
        return join(home, "link.json");
      },
      cause: "it is not a regular file of at most 64 KiB (symbolic-link)",
    },
    {
      label: "over 64 KiB",
      place: (home: string) => {
        writeFileSync(join(home, "big.json"), "made-up".repeat(10_000));
        return join(home, "big.json");
      },
      cause: "it is not a regular file of at most 64 KiB (over-limit)",
    },
    {
      label: "malformed",
      place: (home: string) => {
        writeFileSync(join(home, "wrong.json"), `wrong ${secret}`);
        return join(home, "wrong.json");
      },
      cause: "the file does not say made-up",
    },
    {
      label: "not readable by this user",
      place: (home: string) => {
        writeFileSync(join(home, "locked.json"), secret, { mode: 0o000 });
        return join(home, "locked.json");
      },
      cause: "it cannot be read (EACCES)",
    },
    {
      label: "named with more letters than a file name takes",
      place: (home: string) => join(home, "k".repeat(300)),
      cause: "it cannot be read (ENAMETOOLONG)",
    },
    {
      label: "the root folder",
      place: () => "/",
      cause: "it is not a regular file of at most 64 KiB (not-regular)",
    },
  ])(
    "a file that is $label is refused before any Setup check looks, in one stop with the values that are missing too",
    async ({ place, cause }) => {
      const { studio, looks, handed } = handover();
      const path = place(studio.home);
      const result = await studio.run(["setup", "--made-up-key", path]);
      expect(result).toMatchObject({
        causeCode: "DOMAIN_SETUP_INPUT_NEEDED",
        exitCode: 3,
        transactionState: "unchanged",
        data: {
          missing: [
            {
              setting: null,
              question: key.text,
              allowed: key.allowed,
              flag: "--made-up-key",
              cause,
            },
            { setting: "made-up-owner", cause: "not set" },
          ],
          person: [],
        },
      });
      expect(looks).toEqual([]);
      expect(handed).toEqual([]);
      expect(result.message).not.toContain(studio.home);
      expect(result.message).not.toContain("7c1f");
    },
  );

  test("a file for a Setup check that already passes is not used, and Setup says so", async () => {
    const { studio, handed, file } = handover({ present: true });
    const result = await studio.run([
      "setup",
      "--made-up-key",
      file("key.json", secret),
    ]);
    expect(result).toMatchObject({
      causeCode: "SUCCESS_UNCHANGED",
      exitCode: 0,
    });
    expect(result.message).toContain(
      "Setup did not use --made-up-key: keep.client.present already passes.",
    );
    expect(handed).toEqual([]);
  });
});

test("a stop for missing values also lists the person repairs, so the person is asked once", async () => {
  const studio = skeleton({
    questions: [owner],
    checks: () => [
      {
        id: "studio.signed-in",
        requires: [],
        settings: ["made-up-owner"],
        look: () =>
          Promise.resolve({
            status: "fail",
            cause: "made-up owner not set",
            repair: {
              applicability: "setup",
              action: "Run agent-content-studio setup",
            },
          }),
      },
      {
        id: "keep.client.present",
        requires: [],
        look: () =>
          Promise.resolve({
            status: "fail",
            cause: "made-up key missing",
            repair: { applicability: "person", action: "Make a made-up key" },
          }),
      },
    ],
  });
  const result = await studio.run(["setup"]);
  expect(result).toMatchObject({
    causeCode: "DOMAIN_SETUP_INPUT_NEEDED",
    data: {
      missing: [{ flag: "--made-up-owner" }],
      person: [{ id: "keep.client.present", action: "Make a made-up key" }],
    },
  });
  expect(result.message).toContain(
    "It also needs the person for keep.client.present: Make a made-up key.",
  );
});
