import { createHash } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { readRootedFile, writeRootedFile } from "agent-cli-kernel/rooted-file";
import type { FolderState } from "../drive/keep-fixes.ts";

const words = new TextEncoder().encode(
  "Setup asked Drive to make the Keep folder and has not saved its ID yet.\n",
);

function reasonOf(error: unknown): string {
  const code: unknown = Reflect.get(Object(error), "code");
  return typeof code === "string" ? code : "no reason given";
}

export function keepStateFor(
  stateRoot: string,
  account: string,
  write: typeof writeRootedFile = writeRootedFile,
): FolderState {
  const key = createHash("sha256").update(account.toLowerCase()).digest("hex");
  const name = `keep-folder-asked-${key.slice(0, 16)}`;
  const saved = () => {
    rmSync(join(stateRoot, name), { force: true });
  };
  const release: FolderState["release"] = () => {
    try {
      saved();
      return { kind: "released" };
    } catch (error) {
      return { kind: "stuck", cause: reasonOf(error) };
    }
  };
  return {
    asked: () => {
      try {
        const { kind } = readRootedFile(stateRoot, name, 1024);
        return { kind: kind === "missing" ? "not-asked" : "asked" };
      } catch (error) {
        return { kind: "unreadable", cause: reasonOf(error) };
      }
    },
    ask: () => {
      mkdirSync(stateRoot, { recursive: true });
      const claim = write(stateRoot, name, words, { createOnly: true });
      switch (claim.kind) {
        case "written":
          return "claimed";
        case "unconfirmed":
          return release().kind === "released" ? "failed" : "left-behind";
        case "failed":
          return claim.step === "already-exists" ? "taken" : "failed";
        case "missing":
        case "refused":
          return "failed";
        default: {
          const unhandled: never = claim;
          return unhandled;
        }
      }
    },
    release,
    saved,
  };
}
