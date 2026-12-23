import { station } from "agent-cli-kernel";
import { causes } from "./causes.ts";
import { handoff, repairAction, words } from "./stations.ts";

export function conceptStation<const I extends string>(identity: I) {
  const repair =
    "Pass --concept with the path of a readable JSON file that holds only a caption, a picture, a size and, if you like, why it is funny.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_CONCEPT_UNREADABLE",
      "The Concept file cannot be read as one Concept.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_CONCEPT_UNREADABLE",
    guidance: repairAction(repair),
  });
}

export function imageStudioStation<const I extends string>(identity: I) {
  const repair =
    "Use a release that ships the Adapter the message names; nothing was sent or spent.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_ADAPTER_MISSING",
      "The image Studio has no Adapter in this release.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_ADAPTER_MISSING",
    guidance: repairAction(repair),
  });
}

export function requestRefusedStation<const I extends string>(identity: I) {
  const repair =
    "Run meme make plan with this Concept, read the request and its cost, then run the meme make command it shows.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_YES_MISMATCH",
      "The yes is not for this exact request, so nothing was sent or spent.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_YES_MISMATCH",
    guidance: repairAction(repair),
  });
}

export function runRecordStation<const I extends string>(identity: I) {
  const repair =
    "Run meme look with this Run key to see what it holds, or run meme make plan to start a new Run.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_RUN_USED",
      "The Run key already belongs to other work.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_RUN_USED",
    guidance: repairAction(repair),
  });
}

export function runLabelStation<const I extends string>(identity: I) {
  const repair =
    "Leave out --asked-by to keep the recorded label, or run meme make plan to start a new Run.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_RUN_LABEL_CHANGED",
      "The Run was asked for under another label.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_RUN_LABEL_CHANGED",
    guidance: repairAction(repair),
  });
}

export function memeRunStation<const I extends string>(identity: I) {
  const repair = "Pass the Run key that meme make plan gave.";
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

export function runUnknownStation<const I extends string>(identity: I) {
  const repair =
    "Pass the Run key that meme make plan gave, once meme make has started that Run.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_RUN_UNKNOWN",
      "No meme Run with this key is in user state.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_RUN_UNKNOWN",
    guidance: repairAction(repair),
  });
}

export function notAudioStation<const I extends string>(identity: I) {
  const repair = "Publish a final audio Artifact instead.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_ARTIFACT_NOT_AUDIO",
      "The Artifact is not audio, and only an audio Artifact becomes an Episode.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_ARTIFACT_NOT_AUDIO",
    guidance: repairAction(repair),
  });
}

export function memeImageFinalStation<const I extends string>(identity: I) {
  const repair =
    "Use the picture as it is, or run meme make plan to start another.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_PICTURE_FINAL",
      "The picture is already final, and a final Artifact never changes.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_PICTURE_FINAL",
    guidance: repairAction(repair),
  });
}

export function memeEndingStations<const I extends string>(identity: I) {
  const notDrawn =
    "Do what the message names. Run meme look with this Run key to read the answer again.";
  const drawing =
    "Run meme look with this Run key until it says done, then run the same meme make command again to save the picture.";
  const inDoubt =
    "Look at the image Studio's own usage page before paying again; this Run is never sent twice.";
  return [
    station(causes, {
      ...words(
        identity,
        "DOMAIN_PICTURE_NOT_DRAWN",
        "The image Studio gave a clear answer without a picture.",
        notDrawn,
      ),
      commandIdentity: identity,
      causeCode: "DOMAIN_PICTURE_NOT_DRAWN",
      guidance: handoff(
        "The image Studio gave a clear answer without a picture.",
        notDrawn,
      ),
    }),
    station(causes, {
      ...words(
        identity,
        "DOMAIN_PICTURE_DRAWING",
        "The image Studio is still drawing this Run's picture.",
        drawing,
      ),
      commandIdentity: identity,
      causeCode: "DOMAIN_PICTURE_DRAWING",
      guidance: handoff(
        "The image Studio is still drawing this Run's picture.",
        drawing,
      ),
    }),
    station(causes, {
      ...words(
        identity,
        "DOMAIN_PICTURE_IN_DOUBT",
        "No clear answer came back, so a picture may exist and may be paid for.",
        inDoubt,
      ),
      commandIdentity: identity,
      causeCode: "DOMAIN_PICTURE_IN_DOUBT",
      guidance: handoff(
        "No clear answer came back, so a picture may exist and may be paid for.",
        inDoubt,
      ),
    }),
  ] as const;
}
