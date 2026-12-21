import { createHash } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { readRootedFile, writeRootedFile } from "agent-cli-kernel/rooted-file";

const words = new TextEncoder().encode(
  "Setup asked Drive to make the Keep folder and has not saved its ID yet.\n",
);

export function keepStateFor(stateRoot: string, account: string) {
  const key = createHash("sha256").update(account.toLowerCase()).digest("hex");
  const name = `keep-folder-asked-${key.slice(0, 16)}`;
  return {
    asked: () => readRootedFile(stateRoot, name, 1024).kind !== "missing",
    ask: () => {
      mkdirSync(stateRoot, { recursive: true });
      return writeRootedFile(stateRoot, name, words).kind === "written";
    },
    saved: () => {
      rmSync(join(stateRoot, name), { force: true });
    },
  };
}
