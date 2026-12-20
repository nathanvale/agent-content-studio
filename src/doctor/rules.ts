type CheckId = "tools.pinned" | "packages.locked";

type PortOf<I extends string> = I extends `${infer P}.${string}` ? P : never;

type CheckPort = PortOf<CheckId>;

const checkPorts = {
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

export type CheckEntry = CheckReport & {
  readonly id: CheckId;
  readonly port: CheckPort;
};

export type Check = {
  readonly id: CheckId;
  readonly requires: readonly CheckId[];
  look(): Promise<CheckReport>;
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

async function lookedAt(check: Check): Promise<CheckReport> {
  try {
    return await check.look();
  } catch (error) {
    return unknownReport(
      `${check.id} could not tell: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

async function entryOf(
  check: Check,
  requirements: readonly Promise<CheckEntry>[],
): Promise<CheckEntry> {
  const blocking = (await Promise.all(requirements)).find(
    (entry) => entry.status !== "pass",
  );
  const finding =
    blocking === undefined ? await lookedAt(check) : waitingOn(blocking.id);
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
    settled.set(check.id, entryOf(check, requirements));
  }
  const entries = await Promise.all(settled.values());
  return { status: worst(entries), checks: entries };
}
