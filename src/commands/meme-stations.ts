import { station } from "agent-cli-kernel";
import { causes } from "./causes.ts";
import { handoff, repairAction, unchangedStation, words } from "./stations.ts";

export function conceptStation<const I extends string>(identity: I) {
  const repair =
    "Pass --concept with the path of a readable JSON file that holds only a caption, a scene, a size and, if you like, why it is funny (a topper needs it), items, joke (a Lens needs it) and answers (a cover or topper needs it).";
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

export function answerPictureStation<const I extends string>(identity: I) {
  const repair =
    "Place a readable regular picture file (not a symbolic link or Pack reference) of at most 20 MiB in the Concept file's folder, then run this command again.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_ORIGINAL_UNREADABLE",
      "The picture named in answers.original cannot be read or used.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_ORIGINAL_UNREADABLE",
    guidance: repairAction(repair),
  });
}

export function archetypeRefusedStation<const I extends string>(identity: I) {
  const repair =
    "Run archetype list to see available Archetypes, pass a valid --archetype name, or leave --archetype out.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_ARCHETYPE_INVALID",
      "The chosen Archetype is unknown, broken, has no style, or is a Plain Archetype.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_ARCHETYPE_INVALID",
    guidance: repairAction(repair),
  });
}

export function briefArchetypeRefusedStation<const I extends string>(
  identity: I,
) {
  const repair =
    "Run archetype list to see available Archetypes, then pass --archetype with one or more valid Archetypes (including one with a delivery Lens).";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_ARCHETYPE_INVALID",
      "The chosen Archetype is unknown, broken, is a Plain Archetype, or has no delivery Lens.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_ARCHETYPE_INVALID",
    guidance: repairAction(repair),
  });
}

export function itemRefusedStation<const I extends string>(identity: I) {
  const repair =
    "Run archetype list to check the Archetype's items, keep at most 4 reference images, and keep the finished prompt at most 2000 characters.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_ITEM_INVALID",
      "The Concept's items, reference image count, or finished prompt length cannot be used with this Archetype.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_ITEM_INVALID",
    guidance: repairAction(repair),
  });
}

export function jokeRefusedStation<const I extends string>(identity: I) {
  const repair =
    "Run meme brief with the chosen Archetypes, update the Concept's caption and joke fields to fit the Lens rules, then run this command again.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_JOKE_INVALID",
      "The Concept does not meet the composed Lens rules.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_JOKE_INVALID",
    guidance: repairAction(repair),
  });
}

export function handedInFlagsStation<const I extends string>(identity: I) {
  const repair =
    "For a handed-in picture, pass --made-with (1 to 80 characters on one line) and --source-type (one IPTC digital source type code). Leave both out for a drawing image Studio.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_HAND_IN_INVALID",
      "The --made-with or --source-type flags do not fit the wired image Studio Adapter.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_HAND_IN_INVALID",
    guidance: repairAction(repair),
  });
}

export function imageStudioStation<const I extends string>(identity: I) {
  const repair =
    "Do what the message names; use another release only when it says the Adapter is missing. This command sent nothing to an image Studio and spent nothing.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_ADAPTER_MISSING",
      "The image Studio is not available: its Setting or settings.json could not be used, or this release has no Adapter for it.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_ADAPTER_MISSING",
    guidance: repairAction(repair),
  });
}

export function requestRefusedStation<const I extends string>(identity: I) {
  const repair =
    "Run meme make plan with this Concept, read the Plan, then run the meme make command it shows.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_YES_MISMATCH",
      "The yes is not for this exact request, so this command changed nothing.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_YES_MISMATCH",
    guidance: repairAction(repair),
  });
}

export function promotePlanRefusedStation<const I extends string>(identity: I) {
  const repair =
    "Run artifact promote plan with this Artifact key, review the picture and Provenance, then run the yesCommand it shows.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_YES_MISMATCH",
      "Promoting a meme requires --yes matching the Keep copy fingerprint from artifact promote plan.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_YES_MISMATCH",
    guidance: repairAction(repair),
  });
}

export function promoteNotImageStation<const I extends string>(identity: I) {
  const repair =
    "Run artifact promote with this Artifact key without --yes or --give-up.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_YES_UNEXPECTED",
      "Only a meme image takes --yes or --give-up on artifact promote.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_YES_UNEXPECTED",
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

export function endChangeStation<const I extends string>(identity: I) {
  return unchangedStation(
    identity,
    "With --give-up, the earlier unfinished change was closed, or there was none. No picture was asked for, and nothing was uploaded or deleted.",
  );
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
      "DOMAIN_IMAGE_FINAL",
      "The picture is already final, and a final Artifact never changes.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_IMAGE_FINAL",
    guidance: repairAction(repair),
  });
}

export function handedInImageStation<const I extends string>(identity: I) {
  const repair =
    "Move any file already at the hand-in path away, or make the hand-in folder a folder that can be read, as the message names, then run the same meme make command again.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_IMAGE_EARLY",
      "A file is already at this try's hand-in path before the try started, or the path could not be checked.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_IMAGE_EARLY",
    guidance: repairAction(repair),
  });
}

export function reactionFolderStation<const I extends string>(identity: I) {
  const repair =
    "Set private-folder in your user settings.json to an existing readable folder outside this repository, or repair the named folder or Reaction file, then run this command again.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_REACTION_FOLDER",
      "The private folder is unavailable, missing, or cannot be read, or the Reaction file cannot be read or written.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_REACTION_FOLDER",
    guidance: repairAction(repair),
  });
}

export function reactionNotFinalStation<const I extends string>(identity: I) {
  const repair =
    "Approve the meme with artifact promote plan and the yesCommand it shows, then run meme reaction plan again.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_ARTIFACT_NOT_FINAL",
      "The meme is still a Preview, and a Reaction is recorded only for a final meme.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_ARTIFACT_NOT_FINAL",
    guidance: repairAction(repair),
  });
}

export function reactionRefusedStation<const I extends string>(identity: I) {
  const repair =
    "Pass either --from <sender|recipient> --as <loved|liked|fell-flat> [--words <text>] or --running-gag <on|off> for a final meme image.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_REACTION_INVALID",
      "The Reaction flags or target Artifact cannot be used.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_REACTION_INVALID",
    guidance: repairAction(repair),
  });
}

export function memeEndingStations<const I extends string>(identity: I) {
  const notDrawn =
    "Do what the message names. Run meme look with this Run key to read the answer again.";
  const drawing =
    "Run meme look with this Run key until it says not-saved, then run the same meme make command again to save the picture.";
  const waiting =
    "Save a real PNG picture at the path the message names, then run the same meme make command again.";
  const inDoubt =
    "Look at the image Studio's own usage page before paying again; this Run is never sent twice.";
  return [
    station(causes, {
      ...words(
        identity,
        "DOMAIN_IMAGE_NOT_DRAWN",
        "The image Studio gave a clear answer without a picture.",
        notDrawn,
      ),
      commandIdentity: identity,
      causeCode: "DOMAIN_IMAGE_NOT_DRAWN",
      guidance: handoff(
        "The image Studio gave a clear answer without a picture.",
        notDrawn,
      ),
    }),
    station(causes, {
      ...words(
        identity,
        "DOMAIN_IMAGE_DRAWING",
        "The image Studio is still drawing this Run's picture.",
        drawing,
      ),
      commandIdentity: identity,
      causeCode: "DOMAIN_IMAGE_DRAWING",
      guidance: handoff(
        "The image Studio is still drawing this Run's picture.",
        drawing,
      ),
    }),
    station(causes, {
      ...words(
        identity,
        "DOMAIN_IMAGE_WAITING",
        "No usable handed-in picture is at this Run's path yet.",
        waiting,
      ),
      commandIdentity: identity,
      causeCode: "DOMAIN_IMAGE_WAITING",
      guidance: handoff(
        "No usable handed-in picture is at this Run's path yet.",
        waiting,
      ),
    }),
    station(causes, {
      ...words(
        identity,
        "DOMAIN_IMAGE_IN_DOUBT",
        "No clear answer came back, so a picture may exist and may be paid for.",
        inDoubt,
      ),
      commandIdentity: identity,
      causeCode: "DOMAIN_IMAGE_IN_DOUBT",
      guidance: handoff(
        "No clear answer came back, so a picture may exist and may be paid for.",
        inDoubt,
      ),
    }),
  ] as const;
}
