import { command, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import type { Catalogue } from "../catalogue/catalogue.ts";
import { memeImageBytes } from "./meme-final.ts";
import { memeRunFrom, runArgument } from "./meme-flags.ts";
import {
  findRun,
  artifactState,
  stateWords,
  studioState,
} from "./meme-state.ts";
import {
  imageStudioStation,
  memeRunStation,
  runUnknownStation,
} from "./meme-stations.ts";
import { adapterFor, stepResult } from "./preflight.ts";
import {
  stateUnreadableStation,
  stepStation,
  unchangedStation,
} from "./stations.ts";
import type { Wiring } from "./wiring.ts";

const identity = "agent-content-studio.meme-look";

export function memeLook(wiring: Wiring, catalogue: Catalogue) {
  return command({
    identity,
    route: ["meme", "look"],
    summary:
      "Look up one meme Run by its key: its state, its cost, where its picture is, and any cause with its repair. Changes nothing.",
    input: { ...emptyInput, arguments: [runArgument] },
    capabilities: {},
    stations: [
      unchangedStation(identity, "The Run was found and its state read."),
      memeRunStation(identity),
      runUnknownStation(identity),
      stateUnreadableStation(identity),
      imageStudioStation(identity),
      stepStation(identity),
    ],
    run: async (input, context) => {
      const refuse = (
        causeCode:
          | "DOMAIN_RUN_KEY_INVALID"
          | "DOMAIN_RUN_UNKNOWN"
          | "DOMAIN_STATE_UNREADABLE"
          | "DOMAIN_ADAPTER_MISSING"
          | "DOMAIN_STEP_FAILED",
        message: string,
      ) =>
        context.result(
          { commandIdentity: identity, causeCode },
          { message, data: null, effects: unchangedEffects },
        );
      const looked = (
        message: string,
        askedBy: string,
        state:
          | ReturnType<typeof artifactState>
          | ReturnType<typeof studioState>,
      ) =>
        context.result(
          {
            commandIdentity: identity,
            causeCode: "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
          },
          {
            message,
            data: { run: input.run, askedBy, ...state },
            effects: unchangedEffects,
          },
        );
      const parsed = memeRunFrom(input.run);
      if (!parsed.ok) return refuse(parsed.causeCode, parsed.message);
      const { run } = parsed;
      const found = findRun(catalogue, run);
      if (found.kind === "unreadable")
        return refuse("DOMAIN_STATE_UNREADABLE", found.reason);
      if (found.kind === "missing")
        return refuse(
          "DOMAIN_RUN_UNKNOWN",
          `No meme Run ${run.text} is in user state.`,
        );
      const { record, artifact } = found;
      if (artifact !== null) {
        const bytes = memeImageBytes(catalogue, artifact);
        if (!bytes.ok) return refuse(bytes.causeCode, bytes.message);
        const saved = artifactState(catalogue, artifact);
        return looked(
          `Run ${run.text} is done, and its picture is ${saved.stage}.`,
          record.askedBy,
          saved,
        );
      }
      const studio = adapterFor(wiring.ports.imageStudio, "image Studio");
      if (!studio.ok) return refuse(studio.causeCode, studio.message);
      const answer = await stepResult(() => studio.port.look(run));
      if (!answer.ok) return refuse(answer.causeCode, answer.message);
      const words = stateWords(run, answer.value);
      return looked(
        words.message,
        record.askedBy,
        studioState(answer.value, words),
      );
    },
  });
}
