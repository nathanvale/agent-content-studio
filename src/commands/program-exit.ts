import type { ProgramResult } from "agent-cli-kernel";
import { programDetails } from "agent-cli-kernel/addons/programs";
import type { ProgramExit } from "../doctor/rules.ts";
import { removeAccounts } from "../shared/account-text.ts";

export function programExit(ran: ProgramResult): ProgramExit {
  if (ran.kind === "not-started")
    return { kind: "not-started", reason: removeAccounts(ran.message) };
  if (!ran.terminationConfirmed) return { kind: "left-running" };
  if (programDetails(ran)?.timedOut === true) return { kind: "timed-out" };
  if (ran.exitCode === null) return { kind: "signalled" };
  return {
    kind: ran.outputTruncated ? "cut-short" : "exited",
    exitCode: ran.exitCode,
    stdout: ran.stdout,
    stderr: ran.stderr,
  };
}
