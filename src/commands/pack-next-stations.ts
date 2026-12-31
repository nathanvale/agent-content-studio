import { station } from "agent-cli-kernel";
import { causes } from "./causes.ts";
import { handoff, repairAction, words } from "./stations.ts";

export function packNextStation<const I extends string>(identity: I) {
  const repair = "Do what the message names, then run pack next plan again.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_PACK_UNREADABLE",
      "The next version of this private Pack cannot be made from the private folder as it is.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_PACK_UNREADABLE",
    guidance: repairAction(repair),
  });
}

export function packYesStation<const I extends string>(identity: I) {
  const repair =
    "Run pack next plan with this Pack, review the Plan, then run the yesCommand it shows.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_YES_MISMATCH",
      "The yes does not match the private folder as it is now, so nothing changed.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_YES_MISMATCH",
    guidance: repairAction(repair),
  });
}

export function packDoubtStation<const I extends string>(identity: I) {
  const trigger =
    "New files may be in the private folder, and not every one is confirmed.";
  const repair =
    "Do what the message names, if it names anything, then run pack next plan again and the yesCommand it shows; it never removes your files.";
  return station(causes, {
    ...words(identity, "DOMAIN_CHANGE_UNCONFIRMED", trigger, repair),
    commandIdentity: identity,
    causeCode: "DOMAIN_CHANGE_UNCONFIRMED",
    guidance: handoff(trigger, repair),
  });
}
