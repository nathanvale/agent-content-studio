import { station } from "agent-cli-kernel";
import { causes } from "./causes.ts";
import { handoff, repairAction, words } from "./stations.ts";

function refused(
  identity: string,
  code: string,
  trigger: string,
  repair: string,
) {
  return {
    ...words(identity, code, trigger, repair),
    guidance: repairAction(repair),
  };
}

function ended(identity: string, code: string, trigger: string) {
  const repair = "Do the next step the message names.";
  return {
    ...words(identity, code, trigger, repair),
    guidance: handoff(trigger, repair),
  };
}

export function infographicStudioStation<const I extends string>(identity: I) {
  return station(causes, {
    ...refused(
      identity,
      "DOMAIN_ADAPTER_MISSING",
      "The infographic Studio is not available: its Setting or settings.json could not be used, or this release has no Adapter for it.",
      "Do what the message names; use another release only when it says the Adapter is missing.",
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_ADAPTER_MISSING",
  });
}

export function infographicRequestStations<const I extends string>(
  identity: I,
) {
  return [
    station(causes, {
      ...refused(
        identity,
        "DOMAIN_KEY_MESSAGE_MISSING",
        "There is no usable key message.",
        "Pass --key-message with the one sentence the infographic must get across.",
      ),
      commandIdentity: identity,
      causeCode: "DOMAIN_KEY_MESSAGE_MISSING",
    }),
    station(causes, {
      ...refused(
        identity,
        "DOMAIN_OUTLINE_INVALID",
        "The Outline cannot be read or used.",
        "Correct what the message names in the Outline file, then run this command again.",
      ),
      commandIdentity: identity,
      causeCode: "DOMAIN_OUTLINE_INVALID",
    }),
    station(causes, {
      ...refused(
        identity,
        "DOMAIN_INFOGRAPHIC_REFUSED",
        "This infographic Studio cannot do what was asked.",
        "If this Run already started, put back what changed and run the same command. If it never started, change what the message names and run infographic make plan again.",
      ),
      commandIdentity: identity,
      causeCode: "DOMAIN_INFOGRAPHIC_REFUSED",
    }),
  ] as const;
}

export function infographicRunStations<const I extends string>(identity: I) {
  return [
    station(causes, {
      ...refused(
        identity,
        "DOMAIN_YES_MISMATCH",
        "The yes is not for this exact request, so this command changed nothing.",
        "If this Run already started, put back what changed and run the same command. If it never started, run infographic make plan and use the command it gives.",
      ),
      commandIdentity: identity,
      causeCode: "DOMAIN_YES_MISMATCH",
    }),
    station(causes, {
      ...refused(
        identity,
        "DOMAIN_RUN_KEY_INVALID",
        "The Run key is not a Run key this tool accepts.",
        "Pass the Run key that infographic make plan gave.",
      ),
      commandIdentity: identity,
      causeCode: "DOMAIN_RUN_KEY_INVALID",
    }),
    station(causes, {
      ...refused(
        identity,
        "DOMAIN_RUN_USED",
        "The Run key already has its picture, or belongs to other work.",
        "Do what the message names.",
      ),
      commandIdentity: identity,
      causeCode: "DOMAIN_RUN_USED",
    }),
  ] as const;
}

export function infographicEndingStations<const I extends string>(identity: I) {
  return [
    station(causes, {
      ...ended(
        identity,
        "DOMAIN_IMAGE_NOT_DRAWN",
        "The infographic Studio gave a clear answer without a picture.",
      ),
      commandIdentity: identity,
      causeCode: "DOMAIN_IMAGE_NOT_DRAWN",
    }),
    station(causes, {
      ...ended(
        identity,
        "DOMAIN_IMAGE_DRAWING",
        "The infographic Studio is still drawing the picture.",
      ),
      commandIdentity: identity,
      causeCode: "DOMAIN_IMAGE_DRAWING",
    }),
    station(causes, {
      ...ended(
        identity,
        "DOMAIN_IMAGE_IN_DOUBT",
        "No clear answer came back, so a picture may exist and may have cost money.",
      ),
      commandIdentity: identity,
      causeCode: "DOMAIN_IMAGE_IN_DOUBT",
    }),
  ] as const;
}

export function infographicDescriptionStation<const I extends string>(
  identity: I,
) {
  return station(causes, {
    ...refused(
      identity,
      "DOMAIN_DESCRIPTION_REFUSED",
      "The written description is missing, cannot be used, or was given for something that is not an infographic.",
      "Do what the message names, then run artifact promote plan again.",
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_DESCRIPTION_REFUSED",
  });
}

export function infographicFinalStation<const I extends string>(identity: I) {
  return station(causes, {
    ...refused(
      identity,
      "DOMAIN_INFOGRAPHIC_FINAL",
      "The infographic is already final, and a final Artifact never changes.",
      "Use the picture the message names, or run infographic make plan to make another.",
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_INFOGRAPHIC_FINAL",
  });
}

export function infographicOnlyStation<const I extends string>(identity: I) {
  return station(causes, {
    ...refused(
      identity,
      "DOMAIN_INFOGRAPHIC_REFUSED",
      "The Artifact is not an infographic.",
      "Pass the Artifact key of an infographic that state report lists as waiting.",
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_INFOGRAPHIC_REFUSED",
  });
}
