import { describe, expect, test } from "bun:test";
import { rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { keepSettingsFromState } from "../src/commands/keep-settings.ts";
import { testFolder } from "./support/test-folder.ts";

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
