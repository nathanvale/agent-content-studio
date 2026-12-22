import { describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  driveKeepChecksFor,
  driveKeepFor,
} from "../src/commands/keep-wiring.ts";
import {
  keepCheckSettings,
  keepSettingsFromState,
} from "../src/commands/keep-settings.ts";
import { accountOf } from "../src/settings/rules.ts";
import { fakeGog } from "./support/fakes/keep-checks-fake-gog.ts";
import { makePreview, skeleton } from "./support/skeleton.ts";
import { containing } from "./support/keep-checks-reports.ts";
import { testFolder } from "./support/test-folder.ts";
import { foundAt } from "./support/program-ready.ts";

function refusalFor(prepare: (home: string, where: string) => void) {
  const home = testFolder("keep-settings-");
  const where = join(home, "settings.json");
  try {
    prepare(home, where);
    const [folder] = keepSettingsFromState(home);
    return { where, folder };
  } finally {
    rmSync(home, { recursive: true });
  }
}

describe("the Keep Settings reader refuses a user Layer it must not follow", () => {
  test("a settings.json that is a symbolic link is refused with a replace-it repair", () => {
    const { where, folder } = refusalFor((home, path) => {
      writeFileSync(join(home, "real.json"), "{}");
      symlinkSync(join(home, "real.json"), path);
    });
    expect(folder).toEqual({
      ok: false,
      cause: `The user Layer at ${where} cannot be read (symbolic-link)`,
      repair: `Replace ${where} with a regular file (not a link or a folder), then run this command again.`,
    });
  });

  test("a settings.json this user may not read is refused with a permission repair", () => {
    const { where, folder } = refusalFor((_home, path) => {
      writeFileSync(path, "{}", { mode: 0o000 });
    });
    expect(folder).toEqual({
      ok: false,
      cause: `The user Layer at ${where} cannot be read (EACCES)`,
      repair: `Give your user read permission on ${where} (or move it aside), then run this command again.`,
    });
  });

  test("a settings.json path longer than the disk takes is refused with a check-the-path repair", () => {
    const stateRoot = join(testFolder("keep-settings-"), "k".repeat(300));
    const where = join(stateRoot, "settings.json");
    const [folder] = keepSettingsFromState(stateRoot);
    expect(folder).toEqual({
      ok: false,
      cause: `The user Layer at ${where} cannot be read (ENAMETOOLONG)`,
      repair: `Check the path ${where} and its disk, then run this command again.`,
    });
  });

  test("a settings.json over 64 KiB is refused with a shrink-it repair", () => {
    const { where, folder } = refusalFor((_home, path) => {
      writeFileSync(path, `{"pad":"${"x".repeat(70 * 1024)}"}`);
    });
    expect(folder).toEqual({
      ok: false,
      cause: `The user Layer at ${where} cannot be read (over-limit)`,
      repair: `Shrink ${where} to at most 64 KiB, then run this command again.`,
    });
  });
});

describe("a user Settings file that is not JSON, with an address outside quotes", () => {
  const malformed = '{ "keep-account": janedoe@example.com }';

  test.each([
    [["doctor"]],
    [["doctor", "--json"]],
    [["setup", "--no-input"]],
    [["setup", "--no-input", "--json"]],
  ])("prints none of the file's own words from %j", async (args) => {
    const fake = fakeGog();
    const state = join(fake.root, "state");
    mkdirSync(state);
    writeFileSync(join(state, "settings.json"), malformed);
    const ran = await skeleton({
      checks: driveKeepChecksFor(state, foundAt(fake.gog)),
    }).runPlain(args);
    const printed = `${ran.stdout}${ran.stderr}`;
    expect(printed).toContain("is not UTF-8 JSON");
    expect(printed).not.toContain("janedoe");
  });

  test.each([
    [["artifact", "promote"], []],
    [["artifact", "promote"], ["--json"]],
    [["artifact", "promote", "plan"], []],
    [["artifact", "promote", "plan"], ["--json"]],
  ])("prints none of the file's own words from %j %j", async (route, flags) => {
    const studio = skeleton({
      keepAdapter: (stateRoot) =>
        driveKeepFor(stateRoot, foundAt("/made-up/bin/gog")),
    });
    const key = await makePreview(studio, "run-malformed-settings");
    writeFileSync(join(studio.stateRoot, "settings.json"), malformed);
    const ran = await studio.runPlain([...route, key, ...flags]);
    const printed = `${ran.stdout}${ran.stderr}`;
    expect(printed).toContain("is not UTF-8 JSON");
    expect(printed).not.toContain("janedoe");
  });
});

test.each([
  "made-up@example.com",
  "made-up+notes@example.com",
  "made-up@mail.made-up.example.com",
])("the account %s is one email address", (account) => {
  expect(accountOf(account)).toBe(account);
});

test.each([
  "made-up@example.com,",
  "made-up@example.com.",
  "<made-up@example.com>",
  "made-up@example",
  "made-up@example..com",
])("the account %s is refused", (account) => {
  expect(accountOf(account)).toBeUndefined();
});

describe("a user Settings file that is not a JSON object", () => {
  test.each(["[]", "null", '"words"', "7"])(
    "%s is the person's to rewrite, and no Keep Fix may make a folder",
    (text) => {
      const stateRoot = testFolder("keep-settings-");
      writeFileSync(join(stateRoot, "settings.json"), text);
      const read = keepCheckSettings(stateRoot);
      expect(read.folderUnset).toBe(false);
      expect(read.folder).toMatchObject({
        ok: false,
        applicability: "person",
        cause: containing("is not a JSON object"),
      });
    },
  );

  test.each([undefined, "{}"])(
    "%s leaves the folder for Setup to make",
    (text) => {
      const stateRoot = testFolder("keep-settings-");
      if (text !== undefined)
        writeFileSync(join(stateRoot, "settings.json"), text);
      expect(keepCheckSettings(stateRoot).folderUnset).toBe(true);
    },
  );
});
