import { describe, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { driveKeepFor } from "../src/commands/keep-wiring.ts";
import { keepFolder } from "./support/fakes/drive.ts";
import { testFolder } from "./support/test-folder.ts";
import { foundAt } from "./support/program-ready.ts";

const settings = JSON.stringify({
  "keep-folder": keepFolder,
  "keep-account": "made-up@example.com",
});

describe("the drive Keep Adapter when gog cannot start", () => {
  test("a gog that never started is refused as not started, with an install repair", async () => {
    const home = testFolder("keep-wiring-");
    try {
      writeFileSync(join(home, "settings.json"), settings);
      const adapter = driveKeepFor(home, foundAt("/made-up/bin/gog"));
      if (adapter.kind !== "per-run") throw new Error("not per-run");
      const unstarted = () =>
        Promise.resolve({
          kind: "not-started" as const,
          program: "/made-up/bin/gog",
          code: "ENOENT",
          message: "ENOENT: no such file",
        });
      const made = adapter.make({ inspect: unstarted, write: unstarted });
      if (!made.ok) throw new Error(made.cause);
      expect(await made.value.ready()).toEqual({
        kind: "refused",
        cause: "gog did not start (ENOENT: no such file)",
        repair:
          "Check that gog is installed and runs from a terminal, then run this command again.",
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
  test("a gog that mise could not look for is refused with a repair that says to check it is installed", async () => {
    const home = testFolder("keep-wiring-");
    try {
      writeFileSync(join(home, "settings.json"), settings);
      const adapter = driveKeepFor(home, () =>
        Promise.resolve({ kind: "could-not-tell", cause: "made-up cause" }),
      );
      if (adapter.kind !== "per-run") throw new Error("not per-run");
      const noRun = () => Promise.reject(new Error("no program runs here"));
      const made = adapter.make({ inspect: noRun, write: noRun });
      if (!made.ok) throw new Error(made.cause);
      expect(await made.value.ready()).toEqual({
        kind: "refused",
        cause: "gog did not start (made-up cause)",
        repair:
          "Check that gog is installed and runs from a terminal, then run this command again.",
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
