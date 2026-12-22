import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { boundary } from "agent-cli-kernel";
import type { ProgramRequest, ProgramResult } from "agent-cli-kernel";
import { readRootedFile } from "agent-cli-kernel/rooted-file";
import { decodeStrict } from "../catalogue/strict-text.ts";
import { localChecks } from "../doctor/local.ts";
import type { Checkout, ToolList } from "../doctor/local.ts";
import { setupChecks } from "../doctor/rules.ts";
import type { FixEnding, FixProgram, ProgramFound } from "../doctor/rules.ts";
import { publishChecks } from "../publish/rules.ts";
import { removeAccounts } from "../shared/account-text.ts";
import type { Ports } from "../shared/ports.ts";
import { findFromMise } from "./program-find.ts";
import { programExit } from "./program-exit.ts";
import { programEnding } from "./program-start.ts";
import type { Wiring } from "./wiring.ts";

const lockfileLimitBytes = 8 * 1024 * 1024;

const installMilliseconds = 600_000;

function endingOf(program: string, ran: ProgramResult): FixEnding {
  const ending = programEnding(program, ran);
  switch (ending.kind) {
    case "not-started":
    case "unconfirmed":
      return { kind: "unconfirmed", cause: ending.cause };
    case "timed-out":
      return {
        kind: "unconfirmed",
        cause: `${program} did not finish within its time limit.`,
      };
    case "exited":
      return {
        kind: "ended",
        exitCode: ending.exitCode,
        said: ending.truncated
          ? "it printed more than Setup reads, so its last words are missing."
          : removeAccounts(ending.stderr.trim().split("\n").at(-1) ?? ""),
      };
    default: {
      const unhandled: never = ending;
      return unhandled;
    }
  }
}

function requestOf(
  root: string,
  path: string,
  args: readonly string[],
  timeoutMilliseconds: number,
): ProgramRequest {
  return {
    executable: boundary.path(path),
    args,
    workingFolder: boundary.path(root),
    timeoutMilliseconds,
    outputLimitBytes: 1_048_576,
    shutdownMilliseconds: 2_000,
  };
}

function fixProgramOf(
  root: string,
  paths: ReadonlyMap<string, string | null>,
): FixProgram {
  return async (change, tool, args) => {
    const misePath = paths.get("mise") ?? null;
    const path = paths.get(tool) ?? null;
    const found: ProgramFound =
      path !== null
        ? { kind: "found", path }
        : tool === "mise"
          ? { kind: "not-found" }
          : await findFromMise(root, change, misePath, tool);
    if (found.kind === "could-not-tell")
      return { kind: "unconfirmed", cause: `${found.cause}.` };
    if (found.kind === "not-found")
      return {
        kind: "unconfirmed",
        cause: `${tool} is not on PATH${tool === "mise" ? "" : ", and mise which found none for this repository"}.`,
      };
    return endingOf(
      [tool, ...args].join(" "),
      await change(requestOf(root, found.path, args, installMilliseconds)),
    );
  };
}

export function checkoutChecks(
  root: string,
  misePath: string | null,
  options: {
    readonly timeoutMilliseconds?: number;
    readonly bunPath?: string | null;
  } = {},
): Wiring["checks"] {
  const limits = { timeoutMilliseconds: options.timeoutMilliseconds ?? 10_000 };
  return (inspect) => {
    const checkout: Checkout = {
      async listTools(): Promise<ToolList> {
        if (misePath === null) return { kind: "missing" };
        const exit = programExit(
          await inspect({
            executable: boundary.path(misePath),
            args: ["ls", "--local", "--current", "--json"],
            workingFolder: boundary.path(root),
            timeoutMilliseconds: limits.timeoutMilliseconds,
            outputLimitBytes: 1_048_576,
            shutdownMilliseconds: 2_000,
          }),
        );
        return exit.kind === "exited" ? { ...exit, kind: "listed" } : exit;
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
    return localChecks(
      checkout,
      fixProgramOf(
        root,
        new Map([
          ["mise", misePath],
          ["bun", options.bunPath ?? null],
        ]),
      ),
    );
  };
}

export function setupChecksFrom(
  ...sources: readonly Wiring["checks"][]
): Wiring["checks"] {
  return (inspect, files) =>
    setupChecks(sources.flatMap((source) => source(inspect, files)));
}

export function publishChecksFor(publish: Ports["publish"]): Wiring["checks"] {
  return () => publishChecks(publish.kind);
}
