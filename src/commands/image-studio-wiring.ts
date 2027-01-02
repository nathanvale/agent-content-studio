import { isAbsolute, join } from "node:path";
import { boundary } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import { HandedInImageStudio } from "../handed-in/image-studio.ts";
import { PictureProgramStudio } from "../image-studio/image-studio.ts";
import { OpenAiInfographicStudio } from "../image-studio/infographic-studio.ts";
import type { ProgramRunner } from "../image-studio/image-studio.ts";
import { studioLimits } from "../image-studio/rules.ts";
import { fieldOf } from "../pack/rules.ts";
import type {
  DrawProblem,
  Ports,
  ProgramRunResult,
  RecordedImageStudio,
} from "../shared/ports.ts";
import { readBytes } from "../shared/read-bytes.ts";
import { parseStrictJson } from "../shared/strict-text.ts";
import { settingsLayerFrom } from "./keep-settings.ts";
import { programExit } from "./program-exit.ts";

const settingName = "picture-program";
const imageCredential = "openai-image-key";

const setupRepair =
  "Check the Credentials setup for the picture program, then run the same command again.";

export const missingCredentialsProblem: DrawProblem = {
  cause:
    "The credentials program could not be found: this command looked on PATH, then in /usr/local/bin",
  repair:
    "Install agent-credentials, or add the folder that holds it to PATH, then run the same command again",
};

function textOf(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function credentialsAnswer(
  stdout: string,
  credential: string,
): ProgramRunResult {
  const parsed = parseStrictJson(new TextEncoder().encode(stdout.trim()));
  const answer = parsed.kind === "ok" ? parsed.value : undefined;
  const result = fieldOf(answer, "result");
  switch (fieldOf(result, "causeCode")) {
    case "SUCCESS_COMPLETED" satisfies keyof typeof commonCauses:
    case "DOMAIN_CREDENTIALS_CHILD_FAILED":
      return { kind: "ended" };
    case "DOMAIN_CREDENTIALS_TIMED_OUT":
      return { kind: "stopped", by: "limit" };
    case "DOMAIN_CREDENTIALS_MISSING":
      return { kind: "missing", credential };
    default:
      return {
        kind: "refused",
        cause:
          textOf(fieldOf(answer, "message")) ??
          "The credentials program gave an answer this tool cannot read.",
        repair: textOf(fieldOf(result, "repairAction")) ?? setupRepair,
      };
  }
}

function credentialsFrom(credentials: string | null): ProgramRunner {
  return {
    runProgram: async ({ program, credential, signal, start }) => {
      if (credentials === null)
        return {
          kind: "refused",
          ...missingCredentialsProblem,
        };
      if (start === undefined)
        return {
          kind: "refused",
          cause:
            "This command was not given a way to start the credentials program",
          repair: setupRepair,
        };
      if (signal.aborted) return { kind: "stopped", by: "signal" };
      const exit = programExit(
        await start({
          executable: boundary.path(credentials),
          args: ["exec", "--label", credential, "--program", program, "--json"],
          timeoutMilliseconds: studioLimits.studioMilliseconds,
          outputLimitBytes: 1_048_576,
          shutdownMilliseconds: 10_000,
        }),
      );
      switch (exit.kind) {
        case "exited":
        case "cut-short":
          return credentialsAnswer(exit.stdout, credential);
        case "timed-out":
        case "unstopped":
          return { kind: "stopped", by: "limit" };
        case "signalled":
        case "left-running":
          return { kind: "stopped", by: "signal" };
        case "not-started":
          return {
            kind: "refused",
            cause: `The credentials program did not start: ${exit.reason}`,
            repair: setupRepair,
          };
        default: {
          const unhandled: never = exit;
          return unhandled;
        }
      }
    },
  };
}

function pictureProgramFrom(
  stateRoot: string,
  credentials: string | null,
):
  | { readonly kind: "not-set"; readonly cause: string }
  | { readonly kind: "unreadable"; readonly cause: string }
  | { readonly kind: "refused"; readonly cause: string }
  | { readonly kind: "ready"; readonly port: PictureProgramStudio } {
  const where = join(stateRoot, "settings.json");
  const layer = settingsLayerFrom(stateRoot, {
    example: `{ "${settingName}": "<the full path of the picture program>" }`,
    rerun: "this command again",
  });
  if (!layer.ok)
    return {
      kind: "unreadable",
      cause: `${layer.cause}. ${layer.repair}`,
    };
  const chosen = fieldOf(layer.value.settings, settingName);
  if (chosen === undefined)
    return {
      kind: "not-set",
      cause: `OpenAI cannot draw an infographic until the ${settingName} Setting in ${where} holds the full path of the picture program. Set it, then run this command again.`,
    };
  if (typeof chosen !== "string" || !isAbsolute(chosen))
    return {
      kind: "refused",
      cause: `The ${settingName} Setting must be the full path of the picture program, or left out to hand in your own pictures. Correct it in ${where}, then run this command again.`,
    };
  return {
    kind: "ready",
    port: new PictureProgramStudio({
      picturesFolder: join(stateRoot, "pictures"),
      credentials: credentialsFrom(credentials),
      program: chosen,
      credential: imageCredential,
      drawProblem: credentials === null ? missingCredentialsProblem : null,
    }),
  };
}

export function imageStudioFor(
  stateRoot: string,
  credentials: string | null,
): Ports["imageStudio"] {
  const made = pictureProgramFrom(stateRoot, credentials);
  switch (made.kind) {
    case "ready":
      return made;
    case "unreadable":
    case "refused":
      return { kind: "missing", module: settingName, cause: made.cause };
    case "not-set":
      return {
        kind: "ready",
        port: new HandedInImageStudio(join(stateRoot, "hand-in"), readBytes),
      };
    default: {
      const unhandled: never = made;
      return unhandled;
    }
  }
}

export function openAiInfographicStudioFor(
  stateRoot: string,
  credentials: string | null,
): Ports["infographicStudio"] {
  const made = pictureProgramFrom(stateRoot, credentials);
  return made.kind === "ready"
    ? { kind: "ready", port: new OpenAiInfographicStudio(made.port) }
    : { kind: "missing", module: settingName, cause: made.cause };
}

export function recordedImageStudiosFor(
  stateRoot: string,
): readonly RecordedImageStudio[] {
  return [
    new HandedInImageStudio(join(stateRoot, "hand-in"), readBytes),
    new PictureProgramStudio({
      picturesFolder: join(stateRoot, "pictures"),
      credentials: credentialsFrom(null),
      program: "",
      credential: imageCredential,
      drawProblem: missingCredentialsProblem,
    }),
  ];
}
