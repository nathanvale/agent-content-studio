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
      const claim = writeRootedFile(stateRoot, name, words, {
        createOnly: true,
      });
      if (claim.kind === "written") return "claimed" as const;
      return claim.kind === "failed" && claim.step === "already-exists"
        ? ("taken" as const)
        : ("failed" as const);
    },
    saved: () => {
      rmSync(join(stateRoot, name), { force: true });
    },
  };
}
