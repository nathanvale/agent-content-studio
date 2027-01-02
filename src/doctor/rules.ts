import type { ProgramRequest, ProgramResult } from "agent-cli-kernel";

type CheckId =
  | "tools.pinned"
  | "packages.locked"
  | "studio.program.pinned"
  | "studio.signed-in"
  | "credentials.found"
  | "keep.client.present"
  | "keep.account.signed-in"
  | "keep.folder.ready"
  | "publish.ready";

type PortOf<I extends string> = I extends `${infer P}.${string}` ? P : never;

type CheckPort = PortOf<CheckId>;

export const checkPorts = {
  "tools.pinned": "tools",
  "packages.locked": "packages",
  "studio.program.pinned": "studio",
  "studio.signed-in": "studio",
  "credentials.found": "credentials",
  "keep.client.present": "keep",
  "keep.account.signed-in": "keep",
  "keep.folder.ready": "keep",
  "publish.ready": "publish",
} as const satisfies { readonly [I in CheckId]: PortOf<I> };

const checkStatuses = [
  "fail",
  "unknown",
  "warn",
  "not set up",
  "pass",
] as const;

type CheckStatus = (typeof checkStatuses)[number];

type Repair<A extends string> = {
  readonly applicability: A;
  readonly action: string;
};

export type CheckReport =
  | { readonly status: "pass"; readonly cause: string; readonly repair: null }
  | {
      readonly status: "fail";
      readonly cause: string;
      readonly repair: Repair<"setup" | "person">;
    }
  | {
      readonly status: "warn";
      readonly cause: string;
      readonly repair: Repair<"person">;
    }
  | {
      readonly status: "not set up";
      readonly cause: string;
      readonly repair: Repair<"none">;
    }
  | {
      readonly status: "unknown";
      readonly cause: string;
      readonly repair: Repair<"wait">;
    };

type CheckEntry = CheckReport & {
  readonly id: CheckId;
  readonly port: CheckPort;
};

export type FixSetting = "keep-folder";

export type FixEnding =
  | { readonly kind: "ended"; readonly exitCode: number; readonly said: string }
  | {
      readonly kind: "person";
      readonly said: string;
      readonly signIns: "go-on" | "stop";
    }
  | {
      readonly kind: "setting";
      readonly setting: FixSetting;
      readonly value: string;
      readonly saved?: () =>
        | { readonly kind: "released" }
        | { readonly kind: "stuck"; readonly said: string };
    }
  | { readonly kind: "unconfirmed"; readonly cause: string };

export type ProgramRun = (request: ProgramRequest) => Promise<ProgramResult>;

type Printed = {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
};

export type ProgramExit =
  | ({ readonly kind: "exited" } & Printed)
  | ({ readonly kind: "cut-short" } & Printed)
  | { readonly kind: "timed-out" }
  | { readonly kind: "signalled" }
  | { readonly kind: "left-running" }
  | { readonly kind: "unstopped" }
  | { readonly kind: "not-started"; readonly reason: string };

export type ProgramFound =
  | { readonly kind: "found"; readonly path: string }
  | { readonly kind: "not-found" }
  | { readonly kind: "could-not-tell"; readonly cause: string };

export type FoundProgramExit =
  | ProgramExit
  | Exclude<ProgramFound, { readonly kind: "found" }>;

export function unknownCause(
  exit: Exclude<FoundProgramExit, { readonly kind: "exited" | "not-found" }>,
  asked: {
    readonly program: string;
    readonly command: string;
    readonly reader: string;
    readonly timeLimit: string;
  },
): string {
  const { program, command, reader, timeLimit } = asked;
  switch (exit.kind) {
    case "not-started":
      return `${program} did not start: ${exit.reason}`;
    case "timed-out":
      return `${command} did not finish within its ${timeLimit}`;
    case "signalled":
      return `${command} was stopped by a signal before it finished: it crashed, or something on this Mac stopped it`;
    case "cut-short":
      return `${command} gave only part of its output: it wrote more than ${reader} reads, or another process kept that output open`;
    case "left-running":
      return `${command} left a process running after it exited, so ${reader} cannot trust its answer`;
    case "unstopped":
      return `${command} did not finish within its ${timeLimit}, and a process it started could not be stopped`;
    case "could-not-tell":
      return exit.cause;
    default: {
      const unhandled: never = exit;
      return unhandled;
    }
  }
}

export type ProgramEnding =
  | {
      readonly kind: "exited";
      readonly exitCode: number;
      readonly stdout: string;
      readonly stderr: string;
      readonly truncated: boolean;
    }
  | { readonly kind: "timed-out" }
  | {
      readonly kind: "not-started";
      readonly cause: string;
      readonly repair: string;
    }
  | { readonly kind: "unconfirmed"; readonly cause: string };

export type StartProgram = (
  change: ProgramRun,
  args: readonly string[],
  limits: {
    readonly timeoutMilliseconds: number;
    readonly input?: Uint8Array;
  },
) => Promise<ProgramEnding>;

export type Fix = {
  readonly program: string;
  readonly person: boolean;
  run(change: ProgramRun): Promise<FixEnding>;
};

export type FixProgram = (
  change: ProgramRun,
  tool: string,
  args: readonly string[],
) => Promise<FixEnding>;

export type Question = {
  readonly setting: string;
  readonly text: string;
  readonly allowed: string;
  readonly secret: false;
  parse(
    value: string,
  ):
    | { readonly ok: true; readonly value: string }
    | { readonly ok: false; readonly cause: string };
};

export type BytesQuestion = {
  readonly flag: string;
  readonly check: CheckId;
  readonly text: string;
  readonly allowed: string;
  parse(
    bytes: Uint8Array,
  ): { readonly ok: true } | { readonly ok: false; readonly cause: string };
};

export type FlagBytes = ReadonlyMap<string, Uint8Array>;

export type KeepSetupCheck = Extract<CheckId, `keep.${string}`>;

export type Check = {
  readonly id: CheckId;
  readonly requires: readonly CheckId[];
  readonly fix?: Fix;
  readonly settings?: readonly string[];
  look(signal: AbortSignal): Promise<CheckReport>;
};

export const doctorCommand = "agent-content-studio doctor";
export const setupCommand = "agent-content-studio setup";

export function timeoutText(milliseconds: number): string {
  const seconds = milliseconds / 1000;
  return seconds >= 60 && seconds % 60 === 0
    ? `${String(seconds / 60)} minutes`
    : `${String(seconds)} seconds`;
}

const orderAcrossPorts: Partial<Record<CheckId, CheckId>> = {
  "studio.program.pinned": "tools.pinned",
  "studio.signed-in": "tools.pinned",
  "keep.client.present": "tools.pinned",
};

export function setupChecks(checks: readonly Check[]): readonly Check[] {
  return checks.map((check) => {
    const first = orderAcrossPorts[check.id];
    return first === undefined || !checks.some(({ id }) => id === first)
      ? check
      : { ...check, requires: [first, ...check.requires] };
  });
}

export function unknownReport(
  cause: string,
  toDo = "Fix what the cause names",
): CheckReport {
  return {
    status: "unknown",
    cause,
    repair: {
      applicability: "wait",
      action: `${toDo}, then run ${doctorCommand}`,
    },
  };
}

export function unknownFind(cause: string, program: string): CheckReport {
  return unknownReport(
    cause,
    `Fix what the cause names, or install ${program} if this Mac does not have it`,
  );
}

function waitingOn(requirement: CheckId): CheckReport {
  return {
    status: "unknown",
    cause: `waiting on: ${requirement}`,
    repair: {
      applicability: "wait",
      action: `Repair ${requirement} first, then run ${doctorCommand}`,
    },
  };
}

const satisfying: readonly CheckStatus[] = ["pass", "warn"];

async function lookedAt(
  check: Check,
  signal: AbortSignal,
  capped: Promise<string>,
): Promise<CheckReport> {
  if (signal.aborted) return unknownReport(`${check.id} ${await capped}`);
  try {
    return await Promise.race([
      check.look(signal),
      capped.then((why) => unknownReport(`${check.id} ${why}`)),
    ]);
  } catch (error) {
    return unknownReport(
      `${check.id} could not tell: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

async function entryOf(
  check: Check,
  requirements: readonly Promise<CheckEntry>[],
  signal: AbortSignal,
  capped: Promise<string>,
): Promise<CheckEntry> {
  const blocking = (await Promise.all(requirements)).find(
    (entry) => !satisfying.includes(entry.status),
  );
  const finding =
    blocking === undefined
      ? await lookedAt(check, signal, capped)
      : waitingOn(blocking.id);
  return { id: check.id, port: checkPorts[check.id], ...finding };
}

export type DoctorReport = {
  readonly status: CheckStatus;
  readonly checks: readonly CheckEntry[];
};

function worst(entries: readonly CheckEntry[]): CheckStatus {
  return (
    checkStatuses.find((status) =>
      entries.some((entry) => entry.status === status),
    ) ?? "pass"
  );
}

const runCap = { runMilliseconds: 20_000 };

function cappedRun(
  signal: AbortSignal,
  limits: typeof runCap,
): {
  readonly signal: AbortSignal;
  readonly capped: Promise<string>;
  release(): void;
} {
  const cap = new AbortController();
  const timer = setTimeout(() => {
    cap.abort();
  }, limits.runMilliseconds);
  const stopped = AbortSignal.any([signal, cap.signal]);
  const finished = new AbortController();
  const why = () =>
    cap.signal.aborted
      ? `did not finish within Doctor's ${String(limits.runMilliseconds / 1000)}-second run cap`
      : "did not finish before the run stopped";
  const capped = new Promise<string>((resolve) => {
    if (stopped.aborted) {
      resolve(why());
      return;
    }
    stopped.addEventListener(
      "abort",
      () => {
        resolve(why());
      },
      { once: true, signal: finished.signal },
    );
  });
  return {
    signal: stopped,
    capped,
    release: () => {
      clearTimeout(timer);
      finished.abort();
    },
  };
}

export async function runChecks(
  checks: readonly Check[],
  signal: AbortSignal,
  limits: typeof runCap = runCap,
): Promise<DoctorReport> {
  const listed = new Set<CheckId>();
  for (const check of checks) {
    if (listed.has(check.id))
      throw new Error(`Setup check ${check.id} is listed twice.`);
    const missing = check.requires.find((id) => !listed.has(id));
    if (missing !== undefined)
      throw new Error(
        `Setup check ${check.id} requires ${missing}, which is not listed before it.`,
      );
    listed.add(check.id);
  }
  const run = cappedRun(signal, limits);
  try {
    const settled = new Map<CheckId, Promise<CheckEntry>>();
    for (const check of checks)
      settled.set(
        check.id,
        entryOf(
          check,
          check.requires.flatMap((id) => settled.get(id) ?? []),
          run.signal,
          run.capped,
        ),
      );
    const entries = await Promise.all(settled.values());
    return { status: worst(entries), checks: entries };
  } finally {
    run.release();
  }
}
