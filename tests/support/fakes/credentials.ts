import { spawn } from "node:child_process";
import { sep } from "node:path";
import type {
  CredentialGrant,
  CredentialsPort,
  ProgramRunResult,
} from "../../../src/shared/ports.ts";
import type { CredentialLease } from "./ports.ts";

type ProgramRunRequest = Parameters<CredentialsPort["runProgram"]>[0];

const standardPath = `${sep}usr${sep}bin:${sep}bin`;

class FakeGrant implements CredentialGrant {
  readonly credential: string;
  readonly #secret: string;
  constructor(credential: string, secret: string) {
    this.credential = credential;
    this.#secret = secret;
  }
  deliver(into: (secret: string) => void): void {
    into(this.#secret);
  }
}

type FakeProgramRule = {
  readonly command: readonly string[];
  readonly workingFolder: string;
  readonly home: string;
  readonly envKey: string;
  readonly limitMilliseconds: number;
  readonly graceMilliseconds?: number;
};

type Script = {
  readonly forgetAfterLeases?: number;
  readonly failAfterLeases?: number;
  readonly holdLease?: { readonly at: number; readonly until: Promise<void> };
  readonly programs?: ReadonlyMap<string, FakeProgramRule>;
};

const defaultGraceMilliseconds = 2000;

function signalGroup(pid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    process.kill(-pid, signal);
    return true;
  } catch (error) {
    const code: unknown = Reflect.get(Object(error), "code");
    if (code === "ESRCH") return false;
    if (code === "EPERM") return true;
    throw error;
  }
}

async function waitForGroupGone(pid: number): Promise<void> {
  while (signalGroup(pid, 0))
    await new Promise<void>((resolve) => setImmediate(resolve));
}

async function runChildProgram(
  rule: FakeProgramRule,
  secret: string,
  signal: AbortSignal,
): Promise<ProgramRunResult> {
  if (signal.aborted) return { kind: "stopped", by: "signal" };
  const [executable, ...args] = rule.command;
  if (executable === undefined)
    return {
      kind: "refused",
      cause: "The Credentials program rule has no executable.",
      repair: "Configure a command for the program rule.",
    };
  const child = spawn(executable, args, {
    cwd: rule.workingFolder,
    detached: true,
    stdio: ["ignore", "ignore", "ignore"],
    env: {
      HOME: rule.home,
      LANG: "C",
      PATH: standardPath,
      [rule.envKey]: secret,
    },
  });
  const pid = child.pid;
  if (pid === undefined)
    return {
      kind: "refused",
      cause: "The Credentials program failed to start.",
      repair: "Check the program path and permissions.",
    };

  let stoppedBy: "limit" | "signal" | null = null;
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  const grace = rule.graceMilliseconds ?? defaultGraceMilliseconds;

  const stopGroup = (by: "limit" | "signal") => {
    if (stoppedBy !== null) return;
    stoppedBy = by;
    signalGroup(pid, "SIGTERM");
    killTimer = setTimeout(() => {
      signalGroup(pid, "SIGKILL");
    }, grace);
  };

  const limitTimer = setTimeout(
    () => stopGroup("limit"),
    rule.limitMilliseconds,
  );
  const onAbort = () => stopGroup("signal");
  signal.addEventListener("abort", onAbort, { once: true });

  const exited = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
    child.once("error", () => resolve());
  });

  try {
    if (signal.aborted) stopGroup("signal");
    await exited;
    if (stoppedBy !== null) await waitForGroupGone(pid);
    return stoppedBy === null
      ? { kind: "ended" }
      : { kind: "stopped", by: stoppedBy };
  } finally {
    clearTimeout(limitTimer);
    if (killTimer !== undefined) clearTimeout(killTimer);
    signal.removeEventListener("abort", onAbort);
  }
}

export class FakeCredentials implements CredentialsPort {
  readonly calls: string[] = [];
  private readonly secrets: ReadonlyMap<string, string>;
  private readonly script: Script;
  constructor(secrets: ReadonlyMap<string, string>, script: Script = {}) {
    this.secrets = secrets;
    this.script = script;
  }

  async lease(credential: string): Promise<CredentialLease> {
    this.calls.push(`lease ${credential}`);
    const count = this.calls.length;
    const { holdLease, forgetAfterLeases, failAfterLeases } = this.script;
    if (holdLease !== undefined && holdLease.at === count)
      await holdLease.until;
    if (failAfterLeases !== undefined && count > failAfterLeases)
      throw new Error(
        `The Credentials Port failed while it held ${this.secrets.get(credential) ?? "nothing"}.`,
      );
    const secret =
      forgetAfterLeases !== undefined && count > forgetAfterLeases
        ? undefined
        : this.secrets.get(credential);
    return secret === undefined
      ? { kind: "missing", credential }
      : { kind: "granted", grant: new FakeGrant(credential, secret) };
  }

  async runProgram(request: ProgramRunRequest): Promise<ProgramRunResult> {
    this.calls.push(`runProgram ${request.program} ${request.credential}`);
    const rule = this.script.programs?.get(request.program);
    if (rule === undefined)
      return {
        kind: "refused",
        cause: `No Credentials rule exists for program ${request.program}.`,
        repair: `Add a rule for ${request.program}, then run the command again.`,
      };
    if (rule.limitMilliseconds <= request.longerThanMilliseconds)
      return {
        kind: "refused",
        cause: `The Credentials rule limit (${String(rule.limitMilliseconds)} ms) is not longer than the program limit (${String(request.longerThanMilliseconds)} ms).`,
        repair:
          "Raise the Credentials rule limit above the program limit, then run the command again.",
      };
    const secret = this.secrets.get(request.credential);
    if (secret === undefined)
      return { kind: "missing", credential: request.credential };
    return await runChildProgram(rule, secret, request.signal);
  }
}
