import { station, stationDefaults } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import { doctorCommand, setupCommand } from "../doctor/rules.ts";
import { causes } from "./causes.ts";
import {
  stateUnreadableStation,
  successStation,
  unchangedStation,
} from "./stations.ts";

export const setupIdentity = "agent-content-studio.setup";
const identity = setupIdentity;
const doctorIdentity = "agent-content-studio.doctor";

const inputRepair = `Ask the person for each value and each person repair the data lists, then run ${setupCommand} again with each value after its flag.`;
const failedRepair = `Do each person repair the message lists, then run ${setupCommand} again, without --no-input when it lists a sign-in.`;
const stepRepair = `Do what the message names, then run ${setupCommand} again. If you cannot repair it, report it as a fault in agent-content-studio.`;
const unfinishedRepair = `Do what the message asks of the person, run ${doctorCommand} to see each Setup check that still fails or waits, do what its repair says, then run ${setupCommand} again.`;
const heldRepair = `Wait for the other ${setupCommand} to end, then run it again.`;
const unresolvedRepair = `Run ${doctorCommand}, then run ${setupCommand} again: every Setup fix is safe to run twice.`;

function nextStep(text: string) {
  return { next: { kind: "instruction", text } } as const;
}

function humanHandoff(reason: string, repair: string) {
  return {
    handoff: {
      owner: "human",
      reason,
      inspect: [
        { kind: "command", command: doctorIdentity, args: [] },
        { kind: "instruction", text: repair },
      ],
    },
  } as const;
}

function handoffWords(code: string, trigger: string, repair: string) {
  return {
    ...stationDefaults,
    trigger,
    repairAction: repair,
    guidance: humanHandoff(trigger, repair),
    independentObservable: `${identity}:${code}`,
  };
}

export function setupStations(retryMilliseconds: number) {
  return [
    successStation(
      identity,
      "Setup ran at least one fix or wrote a value, and every Setup check is now pass, warn or not set up.",
    ),
    unchangedStation(
      identity,
      "Every Setup check was already pass, warn or not set up, so Setup changed nothing.",
    ),
    station(causes, {
      ...stationDefaults,
      commandIdentity: identity,
      causeCode: "DOMAIN_SETUP_INPUT_NEEDED",
      trigger:
        "A value a Setup check needs is not given, not in the user Settings file and not answered at a prompt, or fails its check, or a file given by flag is missing or malformed; the data lists every one with its question, allowed values and flag, and the person repairs.",
      repairAction: inputRepair,
      guidance: nextStep(inputRepair),
      independentObservable: `${identity}:input-needed`,
    }),
    station(causes, {
      ...stationDefaults,
      commandIdentity: identity,
      causeCode: "DOMAIN_SETUP_CHECK_FAILED",
      trigger:
        "Setup has nothing it can run, and a Setup check fails: a person repair, a sign-in that --no-input holds back, or a setup repair with no fix. The message lists every one, and nothing changed.",
      repairAction: failedRepair,
      guidance: nextStep(failedRepair),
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
      causeCode: "TRANSIENT_NOT_STARTED" satisfies keyof typeof commonCauses,
      trigger:
        "Setup has nothing it can run, no Setup check fails, and one is unknown; an unknown never triggers a fix.",
      repairAction: `Wait for or fix what each unknown Setup check names, then run ${setupCommand} again.`,
      guidance: { next: { kind: "retry" } },
      independentObservable: `${identity}:unknown`,
    }),
    station(causes, {
      ...handoffWords(
        "DOMAIN_SETUP_UNFINISHED",
        "Setup ran its fixes, and a Setup check still fails or is unknown: a person repair, a sign-in the person did not finish, a fix that exited non-zero, or a check that cannot tell.",
        unfinishedRepair,
      ),
      commandIdentity: identity,
      causeCode: "DOMAIN_SETUP_UNFINISHED",
    }),
    station(causes, {
      ...handoffWords(
        "DOMAIN_CHANGE_UNCONFIRMED",
        "A fix or the user Settings write did not reach a confirmed end: its program did not start, timed out or was refused when it may have made its change, or the file did not read back.",
        unresolvedRepair,
      ),
      commandIdentity: identity,
      causeCode: "DOMAIN_CHANGE_UNCONFIRMED",
    }),
    station(causes, {
      ...handoffWords(
        "DOMAIN_CHANGE_PARTIAL",
        "Setup confirmed an earlier step, and a later step never started.",
        unresolvedRepair,
      ),
      commandIdentity: identity,
      causeCode: "DOMAIN_CHANGE_PARTIAL",
    }),
    station(causes, {
      ...handoffWords(
        "DOMAIN_CHANGE_HELD",
        `Another ${setupCommand} holds the Setup lock.`,
        heldRepair,
      ),
      commandIdentity: identity,
      causeCode: "DOMAIN_CHANGE_HELD",
    }),
    station(causes, {
      ...handoffWords(
        "DOMAIN_RUN_UNRESOLVED",
        "An earlier Setup change never finished, and this run cannot take it over.",
        unresolvedRepair,
      ),
      commandIdentity: identity,
      causeCode: "DOMAIN_RUN_UNRESOLVED",
    }),
    station(causes, {
      ...handoffWords(
        "DOMAIN_STATE_UNAVAILABLE",
        "The state folder cannot take a change.",
        `Read the message, then repair the state folder under XDG_STATE_HOME/agent-content-studio and run ${setupCommand} again.`,
      ),
      commandIdentity: identity,
      causeCode: "DOMAIN_STATE_UNAVAILABLE",
    }),
    station(causes, {
      ...stationDefaults,
      commandIdentity: identity,
      causeCode: "DOMAIN_STEP_FAILED",
      trigger: "A step failed before Setup changed anything.",
      repairAction: stepRepair,
      guidance: nextStep(stepRepair),
      independentObservable: `${identity}:step-failed`,
    }),
    stateUnreadableStation(identity),
  ] as const;
}
