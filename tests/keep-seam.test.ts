import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { resolveKeepAccount } from "../src/settings/rules.ts";
import type { KeepPort } from "../src/shared/ports.ts";
import { makePreview, skeleton } from "./support/skeleton.ts";

const sourceRoot = resolve(import.meta.dir, "../src");

const allowedGogFiles = new Set(["commands/keep-wiring.ts"]);

function isAllowedGogPath(path: string): boolean {
  const normalized = path.replaceAll("\\", "/");
  return normalized.startsWith("drive/") || allowedGogFiles.has(normalized);
}

function listSourceFiles(folder: string): string[] {
  return readdirSync(folder, { recursive: true })
    .map((entry) => join(folder, String(entry)))
    .filter((full) => statSync(full).isFile())
    .sort();
}

describe("the Keep seam stays tool-neutral outside the gog Adapter", () => {
  test("no file in src/ outside src/drive/ and src/commands/keep-wiring.ts names gog", () => {
    const offenders = listSourceFiles(sourceRoot)
      .filter((full) => !isAllowedGogPath(relative(sourceRoot, full)))
      .filter((full) => /gog/i.test(readFileSync(full, "utf8")))
      .map((full) => relative(sourceRoot, full).replaceAll("\\", "/"));
    expect(offenders).toEqual([]);
  });

  test("keep-account refusals name a Google account and a repair without naming any tool", () => {
    const where = "/made-up/state/settings.json";
    const unset = resolveKeepAccount({}, where);
    const malformed = resolveKeepAccount({ "keep-account": "no at" }, where);
    expect({ unset, malformed }).toEqual({
      unset: {
        ok: false,
        cause: `The keep-account Setting is not set in the user Layer at ${where}`,
        repair: `Add { "keep-account": "<the Google account that owns the keep-folder>" } to ${where}, then run this command again.`,
      },
      malformed: {
        ok: false,
        cause: `The keep-account Setting in ${where} is not a Google account: one email address`,
        repair: `Write the Google account's email address into ${where} as { "keep-account": "<the Google account that owns the keep-folder>" }.`,
      },
    });
  });

  test("artifact promote prints a second Keep Adapter's ready() cause and repair unchanged", async () => {
    const cause =
      "The vault Keep Adapter has no signed-in Google Drive session";
    const repair =
      "Authorize the vault Keep Adapter with vault-keep connect --account owner@example.com, then run this command again.";
    const secondKeep: KeepPort = {
      capabilities: {
        keep: "vault",
        contentHash: "sha256",
        checksum: "none",
        bagIt: true,
      },
      ready: () => Promise.resolve({ kind: "refused", cause, repair }),
      put: () => Promise.reject(new Error("put must not run when refused")),
      find: () => Promise.reject(new Error("find must not run when refused")),
    };
    const studio = skeleton({ keepPort: secondKeep });
    try {
      const key = await makePreview(studio, "run-second-keep");
      const printed = await studio.runPlain(["artifact", "promote", key]);
      expect(printed).toEqual({
        exitCode: 3,
        stdout: "",
        stderr: `agent-content-studio: ${cause}. ${repair} [DOMAIN_KEEP_REFUSED]\nRepair: Do what the message names: follow the Keep Adapter's repair, or set the keep-folder or keep-account Setting in user state. Then run this command again.\n`,
      });
      expect(printed.stderr).not.toMatch(/gog/i);
    } finally {
      rmSync(studio.home, { recursive: true });
    }
  });
});
