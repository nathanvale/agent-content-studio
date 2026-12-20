import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { boundary } from "agent-cli-kernel";
import type { ProgramRequest, ProgramResult } from "agent-cli-kernel";
import { readRootedFile } from "agent-cli-kernel/rooted-file";
import { decodeStrict } from "../catalogue/strict-text.ts";
import { localChecks } from "../doctor/local.ts";
import type { Checkout, ToolList } from "../doctor/local.ts";
import { publishChecks } from "../publish/rules.ts";
import type { Ports } from "../shared/ports.ts";
import type { Wiring } from "./wiring.ts";

const lockfileLimitBytes = 8 * 1024 * 1024;

export function checkoutChecks(
  root: string,
  misePath: string | null,
  limits: { readonly timeoutMilliseconds: number } = {
    timeoutMilliseconds: 10_000,
  },
): Wiring["checks"] {
  return (inspect: (request: ProgramRequest) => Promise<ProgramResult>) => {
    const checkout: Checkout = {
      async listTools(): Promise<ToolList> {
        if (misePath === null) return { kind: "missing" };
        const ran = await inspect({
          executable: boundary.path(misePath),
          args: ["ls", "--local", "--current", "--json"],
          workingFolder: boundary.path(root),
          timeoutMilliseconds: limits.timeoutMilliseconds,
          outputLimitBytes: 1_048_576,
          shutdownMilliseconds: 2_000,
        });
        if (ran.kind === "not-started")
          return { kind: "not-started", reason: ran.message };
        if (
          ran.outputTruncated ||
          !ran.terminationConfirmed ||
          ran.exitCode === null
        )
          return { kind: "unfinished" };
        return {
          kind: "listed",
          exitCode: ran.exitCode,
          stdout: ran.stdout,
          stderr: ran.stderr,
        };
      },
      readLockfile() {
        const read = readRootedFile(root, "bun.lock", lockfileLimitBytes);
        if (read.kind !== "read") return Promise.resolve(undefined);
        const decoded = decodeStrict(read.bytes);
        return Promise.resolve(
          decoded.kind === "ok" ? decoded.text : undefined,
        );
      },
      async installedFolder(name) {
        try {
          return await realpath(join(root, "node_modules", name));
        } catch (error) {
          const code: unknown = Reflect.get(Object(error), "code");
          if (code === "ENOENT" || code === "ENOTDIR") return undefined;
          throw error;
        }
      },
    };
    return localChecks(checkout);
  };
}

export function setupChecksFrom(
  ...sources: readonly Wiring["checks"][]
): Wiring["checks"] {
  return (inspect) => sources.flatMap((source) => source(inspect));
}

export function publishChecksFor(publish: Ports["publish"]): Wiring["checks"] {
  return () => publishChecks(publish.kind);
}
