import {
  command,
  emptyInput,
  station,
  stationDefaults,
  unchangedEffects,
} from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import { doctorCommand, runChecks, setupCommand } from "../doctor/rules.ts";
import type { CheckEntry, DoctorReport } from "../doctor/rules.ts";
import { causes } from "./causes.ts";
import type { Wiring } from "./wiring.ts";

const identity = "agent-content-studio.doctor";

const ready = "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses;
const failed = "DOMAIN_SETUP_CHECK_FAILED" satisfies keyof typeof causes;
const waiting = "TRANSIENT_NOT_STARTED" satisfies keyof typeof commonCauses;

type CheckStatusOf = DoctorReport["status"];

const statusCauses = {
  pass: ready,
  warn: ready,
  "not set up": ready,
  fail: failed,
  unknown: waiting,
} as const satisfies { readonly [S in CheckStatusOf]: keyof typeof causes };

type DoctorCause = (typeof statusCauses)[CheckStatusOf];

function exitLine(cause: DoctorCause): string {
  const statuses = Object.entries(statusCauses)
    .filter(([, each]) => each === cause)
    .map(([status]) => status);
  return `overall ${statuses.join(", ")} exits ${String(causes[cause].exitCode)} (${cause})`;
}

const retryMilliseconds = 10_000;

const failRepair = `Apply the repair of each failing Setup check in the data: do a person repair yourself, then run ${setupCommand}`;
const waitRepair = `Wait for or fix what each unknown Setup check names, then run ${doctorCommand}`;

function entryText(entry: CheckEntry): string {
  const repair =
    entry.repair === null
      ? ""
      : ` Next (${entry.repair.applicability}): ${entry.repair.action}.`;
  return `${entry.id} ${entry.status}: ${entry.cause}${repair}`;
}

function messageOf(report: DoctorReport, verbose: boolean): string {
  const { status, checks: entries } = report;
  const passing = entries.filter((entry) => entry.status === "pass").length;
  const shown = verbose
    ? entries
    : entries.filter((entry) => entry.status !== "pass");
  const ports = [...new Set(shown.map((entry) => entry.port))];
  const groups = ports.map(
    (port) =>
      `[${port}] ${shown
        .filter((entry) => entry.port === port)
        .map(entryText)
        .join(" ")}`,
  );
  return [
    `Overall ${status}: ${String(passing)} of ${String(entries.length)} Setup checks pass.`,
    ...groups,
  ].join(" ");
}

export function doctor(wiring: Pick<Wiring, "checks">) {
  return command({
    identity,
    route: ["doctor"],
    summary: `Report whether this Mac can make and keep Artifacts; changes nothing. ${([ready, failed, waiting] as const).map(exitLine).join("; ")}.`,
    input: {
      ...emptyInput,
      options: [
        {
          name: "--verbose",
          aliases: [],
          summary: "Show passing Setup checks too.",
          required: false,
          repeatable: false,
          value: null,
        },
      ],
    },
    capabilities: { programs: true },
    stations: [
      station(causes, {
        ...stationDefaults,
        commandIdentity: identity,
        causeCode: ready,
        trigger: `${exitLine(ready)}: no Setup check failed or could not tell.`,
        repairAction: null,
        guidance: { next: { kind: "done" } },
        independentObservable: `${identity}:ready`,
      }),
      station(causes, {
        ...stationDefaults,
        commandIdentity: identity,
        causeCode: failed,
        trigger: `${exitLine(failed)}: a Setup check failed, and the data lists every check with its repair.`,
        repairAction: failRepair,
        guidance: { next: { kind: "instruction", text: failRepair } },
        independentObservable: `${identity}:failed`,
      }),
      station(causes, {
        ...stationDefaults,
        retryDelayPolicy: {
          kind: "bounded",
          minimumMilliseconds: retryMilliseconds,
          maximumMilliseconds: retryMilliseconds,
        },
        commandIdentity: identity,
        causeCode: waiting,
        trigger: `${exitLine(waiting)}: a Setup check could not tell or waits on another, and the message names each one.`,
        repairAction: waitRepair,
        guidance: { next: { kind: "retry" } },
        independentObservable: `${identity}:unknown`,
      }),
    ],
    run: async (input, context) => {
      const report = await runChecks(
        wiring.checks((request) => context.programs.inspect(request)),
      );
      const message = messageOf(report, input["--verbose"] === true);
      const cause = statusCauses[report.status];
      if (cause === waiting)
        return context.result(
          { commandIdentity: identity, causeCode: cause },
          {
            message,
            data: null,
            effects: unchangedEffects,
            retryDelayMilliseconds: retryMilliseconds,
          },
        );
      return context.result(
        { commandIdentity: identity, causeCode: cause },
        { message, data: report, effects: unchangedEffects },
      );
    },
    plain: () => [],
  });
}
