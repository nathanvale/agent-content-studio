import type { ProgramRequest, ProgramResult } from "agent-cli-kernel";

type CheckId = "tools.pinned" | "packages.locked";

type PortOf<I extends string> = I extends `${infer P}.${string}` ? P : never;

type CheckPort = PortOf<CheckId>;

export const checkPorts = {
  "tools.pinned": "tools",
  "packages.locked": "packages",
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

export type FixEnding =
  | { readonly kind: "ended"; readonly exitCode: number; readonly said: string }
  | { readonly kind: "unconfirmed"; readonly cause: string };

export type ProgramRun = (request: ProgramRequest) => Promise<ProgramResult>;

export type Fix = {
  readonly program: string;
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

export type Check = {
  readonly id: CheckId;
  readonly requires: readonly CheckId[];
  readonly fix?: Fix;
  readonly settings?: readonly string[];
  look(signal: AbortSignal): Promise<CheckReport>;
};

export const doctorCommand = "agent-content-studio doctor";
export const setupCommand = "agent-content-studio setup";

export function unknownReport(cause: string): CheckReport {
  return {
    status: "unknown",
    cause,
    repair: {
      applicability: "wait",
      action: `Fix what the cause names, then run ${doctorCommand}`,
    },
  };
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
): Promise<CheckReport> {
  try {
    return await check.look(signal);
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
): Promise<CheckEntry> {
  const blocking = (await Promise.all(requirements)).find(
    (entry) => !satisfying.includes(entry.status),
  );
  const finding =
    blocking === undefined
      ? await lookedAt(check, signal)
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

export async function runChecks(
  checks: readonly Check[],
  signal: AbortSignal,
): Promise<DoctorReport> {
  const settled = new Map<CheckId, Promise<CheckEntry>>();
  for (const check of checks) {
    if (settled.has(check.id))
      throw new Error(`Setup check ${check.id} is listed twice.`);
    const requirements = check.requires.map((id) => {
      const entry = settled.get(id);
      if (entry === undefined)
        throw new Error(
          `Setup check ${check.id} requires ${id}, which is not listed before it.`,
        );
      return entry;
    });
    settled.set(check.id, entryOf(check, requirements, signal));
  }
  const entries = await Promise.all(settled.values());
  return { status: worst(entries), checks: entries };
}
