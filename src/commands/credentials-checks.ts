import { isAbsolute } from "node:path";
import type { CheckReport } from "../doctor/rules.ts";
import { fieldOf } from "../pack/rules.ts";
import { messageText } from "./change-ending.ts";
import { missingCredentialsProblem } from "./image-studio-wiring.ts";
import { settingsLayerFrom } from "./keep-settings.ts";
import type { Wiring } from "./wiring.ts";

const settingName = "picture-program";

function checkCredentials(
  stateRoot: string,
  credentials: string | null,
): CheckReport {
  const layer = settingsLayerFrom(stateRoot, {
    example: `{ "${settingName}": "<the full path of the picture program>" }`,
    rerun: "agent-content-studio doctor",
  });
  if (!layer.ok)
    return {
      status: "fail",
      cause: `${messageText(layer.cause)}.`,
      repair: {
        applicability: "person",
        action: messageText(layer.repair),
      },
    };
  const { settings, where } = layer.value;
  const chosen = fieldOf(settings, settingName);
  if (chosen === undefined)
    return {
      status: "not set up",
      cause:
        "No picture-program Setting is set, so memes use handed-in pictures and OpenAI drawing is not turned on.",
      repair: {
        applicability: "none",
        action:
          "Nothing to do now: add picture-program to settings.json only when you want Content Studio to draw pictures with OpenAI",
      },
    };
  if (typeof chosen !== "string" || !isAbsolute(chosen))
    return {
      status: "fail",
      cause: `The ${settingName} Setting in ${where} must be the full path of the picture program, or left out to hand in your own pictures.`,
      repair: {
        applicability: "person",
        action: `Correct ${settingName} in ${where}, or remove it to hand in your own pictures`,
      },
    };
  if (credentials === null)
    return {
      status: "fail",
      cause: `${messageText(missingCredentialsProblem.cause)}.`,
      repair: {
        applicability: "person",
        action: messageText(missingCredentialsProblem.repair),
      },
    };
  return {
    status: "pass",
    cause: `The credentials program is at ${credentials}; credentials.found checks only that the program is there, not the key or its rule.`,
    repair: null,
  };
}

export function credentialsChecksFor(
  stateRoot: string,
  credentials: string | null,
): Wiring["checks"] {
  return () => [
    {
      id: "credentials.found",
      requires: [],
      look: () => Promise.resolve(checkCredentials(stateRoot, credentials)),
    },
  ];
}
