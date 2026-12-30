import { station, stationDefaults } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import { setupCommand } from "../doctor/rules.ts";
import { causes } from "./causes.ts";

export const reportIdentity = "agent-content-studio.state-report";

const reportStep = {
  kind: "command",
  command: reportIdentity,
  args: [],
} as const;

export function successStation<const I extends string>(
  identity: I,
  trigger: string,
) {
  return station(causes, {
    ...stationDefaults,
    commandIdentity: identity,
    causeCode: "SUCCESS_COMPLETED" satisfies keyof typeof commonCauses,
    trigger,
    repairAction: null,
    guidance: { next: { kind: "done" } },
    independentObservable: `${identity}:completed`,
  });
}

export function unchangedStation<const I extends string>(
  identity: I,
  trigger: string,
) {
  return station(causes, {
    ...stationDefaults,
    commandIdentity: identity,
    causeCode: "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
    trigger,
    repairAction: null,
    guidance: { next: { kind: "done" } },
    independentObservable: `${identity}:looked`,
  });
}

export function words(
  identity: string,
  code: string,
  trigger: string,
  repair: string,
) {
  return {
    ...stationDefaults,
    trigger,
    repairAction: repair,
    independentObservable: `${identity}:${code}`,
  };
}

export function repairAction(text: string) {
  return { next: { kind: "instruction", text } } as const;
}

export function handoff(reason: string, repair: string) {
  return {
    handoff: {
      owner: "human",
      reason,
      inspect: [reportStep, { kind: "instruction", text: repair }],
    },
  } as const;
}

function resumeRepair(rerun: string): string {
  return `Run state report to see the change, then run ${rerun} with the same key; it finds what was done before doing anything again.`;
}

function messageFirstRepair(rerun: string): string {
  return `Do what the message names first. Only when it names nothing else, run state report to see the change, then run ${rerun} with the same key`;
}

function heldStation<const I extends string>(identity: I) {
  const repair = "Wait for that change to end, then run this command again.";
  const cause =
    "Another change holds a lock this command needs: its Artifact, its Episode or the Studio's Job admission.";
  return station(causes, {
    ...words(identity, "DOMAIN_CHANGE_HELD", cause, repair),
    commandIdentity: identity,
    causeCode: "DOMAIN_CHANGE_HELD",
    guidance: handoff(cause, repair),
  });
}

function unresolvedStation<const I extends string>(identity: I) {
  const repair =
    "Run state report to see the case and its effects, then check them by hand; the case stays until a qualified close exists.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_RUN_UNRESOLVED",
      "An earlier change to this Run, Artifact or Episode never finished, and this command cannot resume it.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_RUN_UNRESOLVED",
    guidance: handoff(
      "An earlier change to this Run, Artifact or Episode never finished, and this command cannot resume it.",
      repair,
    ),
  });
}

function unavailableStation<const I extends string>(identity: I) {
  const repair =
    "Read the message, then repair the state folder under XDG_STATE_HOME/agent-content-studio and run this command again.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_STATE_UNAVAILABLE",
      "The state folder cannot take a change.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_STATE_UNAVAILABLE",
    guidance: handoff("The state folder cannot take a change.", repair),
  });
}

function unconfirmedStation<const I extends string>(
  identity: I,
  rerun: string,
) {
  const repair = `${messageFirstRepair(rerun)}.`;
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_CHANGE_UNCONFIRMED",
      "A change started and was not confirmed, such as a Studio Job whose creation sent no reply back.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_CHANGE_UNCONFIRMED",
    guidance: handoff(
      "A change started and was not confirmed, such as a Studio Job whose creation sent no reply back.",
      repair,
    ),
  });
}

function pendingStation<const I extends string>(identity: I, rerun: string) {
  const repair = resumeRepair(rerun);
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_JOB_PENDING",
      "The Studio Job is recorded and did not finish within the timeout.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_JOB_PENDING",
    guidance: handoff(
      "The Studio Job is recorded and did not finish within the timeout.",
      repair,
    ),
  });
}

function jobFailedStation<const I extends string>(identity: I, repair: string) {
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_JOB_FAILED",
      "The Studio Job is recorded and ended failed.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_JOB_FAILED",
    guidance: handoff("The Studio Job is recorded and ended failed.", repair),
  });
}

export function partialStation<const I extends string>(
  identity: I,
  rerun: string,
) {
  const repair = `${messageFirstRepair(rerun)}; it finds what was done before doing anything again.`;
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_CHANGE_PARTIAL",
      "An earlier step is confirmed and a later step never started.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_CHANGE_PARTIAL",
    guidance: handoff(
      "An earlier step is confirmed and a later step never started.",
      repair,
    ),
  });
}

export function adapterStation<const I extends string>(identity: I) {
  const repair =
    "Use a release that ships the Adapter the message names; plans and state report work without it.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_ADAPTER_MISSING",
      "A Port this command needs has no Adapter in this release.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_ADAPTER_MISSING",
    guidance: repairAction(repair),
  });
}

export function keepRefusedStation<const I extends string>(identity: I) {
  const repair =
    "Do what the message names: follow the Keep Adapter's repair, or set the keep-folder or keep-account Setting in user state. Then run this command again.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_KEEP_REFUSED",
      "The Keep Port cannot take a copy: its Adapter is not ready, or the keep-folder or keep-account Setting in user state is unset or invalid.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_KEEP_REFUSED",
    guidance: repairAction(repair),
  });
}

export function signInStation<const I extends string>(identity: I) {
  const repair = `Run ${setupCommand} at this Mac's own screen, or through screen sharing, to sign in to the Studio Account again, then run this command again.`;
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_SIGN_IN_NEEDED",
      "The Studio Account is signed out or its sign-in expired.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_SIGN_IN_NEEDED",
    guidance: repairAction(repair),
  });
}

export function sourceStation<const I extends string>(identity: I) {
  const repair =
    "Pass --source with the path of a readable Markdown file of at most 1 MB.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_SOURCE_UNREADABLE",
      "The Source file cannot be read as UTF-8 text.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_SOURCE_UNREADABLE",
    guidance: repairAction(repair),
  });
}

export function sourceChangedStation<const I extends string>(identity: I) {
  const repair =
    "Leave out --run to start a new Run for the changed Source, or restore the Source and run the same command again.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_SOURCE_CHANGED",
      "The Source differs from the one this Run's Studio Job was made from.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_SOURCE_CHANGED",
    guidance: repairAction(repair),
  });
}

export function settingsChangedStation<const I extends string>(identity: I) {
  const repair =
    "Restore the Pack or Profile that made the Job and run the same command again, or start a new Run with artifact make without --run.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_SETTINGS_CHANGED",
      "The resolved Settings differ from those this Studio Job was made with.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_SETTINGS_CHANGED",
    guidance: repairAction(repair),
  });
}

export function packStation<const I extends string>(identity: I) {
  const repair =
    "Upgrade agent-content-studio to a release that reads the Pack's packFormat, or repair the Pack the message names.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_PACK_UNREADABLE",
      "A Pack the Archetype composes cannot be read by the Pack parser.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_PACK_UNREADABLE",
    guidance: repairAction(repair),
  });
}

export function artifactUnknownStation<const I extends string>(identity: I) {
  const repair =
    "Run state report to list Artifact keys, then run this command with one of them.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_ARTIFACT_UNKNOWN",
      "No Artifact with this key is in user state.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_ARTIFACT_UNKNOWN",
    guidance: repairAction(repair),
  });
}

function jobLimitStation<const I extends string>(identity: I) {
  const repair =
    "Wait for a running Job to finish (state report lists them), then run this command again.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_JOB_LIMIT_REACHED",
      "The Studio already runs as many Jobs as it allows at once.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_JOB_LIMIT_REACHED",
    guidance: repairAction(repair),
  });
}

export function notPreviewStation<const I extends string>(identity: I) {
  const repair =
    "Publish it with episode publish, or make a new Preview with artifact make.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_ARTIFACT_NOT_PREVIEW",
      "The Artifact is already final, and a final Artifact never changes.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_ARTIFACT_NOT_PREVIEW",
    guidance: repairAction(repair),
  });
}

export function notFinalStation<const I extends string>(identity: I) {
  const repair =
    "Promote it first with artifact promote, then publish the final Artifact.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_ARTIFACT_NOT_FINAL",
      "The Artifact is a Preview, and a Preview never reaches a Feed.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_ARTIFACT_NOT_FINAL",
    guidance: repairAction(repair),
  });
}

export function feedUnknownStation<const I extends string>(identity: I) {
  const repair =
    "Pass --feed with the name of a Feed the Publish Port knows, such as test.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_FEED_UNKNOWN",
      "The Publish Port knows no Feed with this name; there is no default Feed.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_FEED_UNKNOWN",
    guidance: repairAction(repair),
  });
}

export function credentialMissingStation<const I extends string>(identity: I) {
  const repair =
    "Store the Credential the message names with the Credentials Port's tool, then publish again.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_CREDENTIAL_MISSING",
      "The Credentials Port holds no Credential for the Publish Port.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_CREDENTIAL_MISSING",
    guidance: repairAction(repair),
  });
}

export function withdrawnStation<const I extends string>(identity: I) {
  const repair =
    "Publish the Artifact to another Feed, or make a new Artifact.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_EPISODE_WITHDRAWN",
      "The Episode was withdrawn from this Feed.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_EPISODE_WITHDRAWN",
    guidance: repairAction(repair),
  });
}

export function stateUnreadableStation<const I extends string>(identity: I) {
  const repair =
    "Read the message, then repair the named file under XDG_STATE_HOME/agent-content-studio.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_STATE_UNREADABLE",
      "The state folder or a catalogue record cannot be read.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_STATE_UNREADABLE",
    guidance: repairAction(repair),
  });
}

export function runKeyStation<const I extends string>(identity: I) {
  const repair =
    "Pass --run with 3 to 64 lower-case letters, digits or dashes, or leave out --run to start a new Run.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_RUN_KEY_INVALID",
      "The Run key is not a Run key this tool accepts.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_RUN_KEY_INVALID",
    guidance: repairAction(repair),
  });
}

export function stepStation<const I extends string>(identity: I) {
  const repair = "Do what the message names, then run this command again.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_STEP_FAILED",
      "A step failed before this command changed anything.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_STEP_FAILED",
    guidance: repairAction(repair),
  });
}

export function studioJobStations<const I extends string>(
  identity: I,
  wording: { readonly rerun: string; readonly failedRepair: string },
) {
  return [
    jobLimitStation(identity),
    stepStation(identity),
    pendingStation(identity, wording.rerun),
    jobFailedStation(identity, wording.failedRepair),
    partialStation(identity, wording.rerun),
    ...coordinationStations(identity, wording.rerun),
  ] as const;
}

export function coordinationStations<const I extends string>(
  identity: I,
  rerun: string,
) {
  return [
    heldStation(identity),
    unresolvedStation(identity),
    unavailableStation(identity),
    unconfirmedStation(identity, rerun),
  ] as const;
}
