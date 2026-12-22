import { station } from "agent-cli-kernel";
import { causes } from "./causes.ts";
import { words } from "./stations.ts";

function jobNotRecordedStation<const I extends string>(identity: I) {
  const repair =
    "Start a new Run: run artifact make without --run, and promote the new Preview.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_JOB_NOT_RECORDED",
      "The Studio lists a Job for this request that user state does not record.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_JOB_NOT_RECORDED",
    guidance: { next: { kind: "instruction", text: repair } },
  });
}

function jobNotListedStation<const I extends string>(identity: I) {
  const repair =
    "Run the same command again first, because a Studio can list a Job late. If the Job is still not listed, start a new Run: run artifact make without --run, and promote the new Preview.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_JOB_NOT_LISTED",
      "User state records a Studio Job for this request that the Studio does not list.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_JOB_NOT_LISTED",
    guidance: { next: { kind: "instruction", text: repair } },
  });
}

export function jobRecordStations<const I extends string>(identity: I) {
  return [
    jobNotListedStation(identity),
    jobNotRecordedStation(identity),
  ] as const;
}
