import { command, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import { RunKey } from "../artifact/rules.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import { runArgument } from "./concept-flags.ts";
import {
  findRun,
  artifactState,
  stateWords,
  studioState,
} from "./concept-state.ts";
import { conceptStudioStation, runUnknownStation } from "./concept-stations.ts";
import { adapterFor, stepResult } from "./preflight.ts";
import {
  runKeyStation,
  stateUnreadableStation,
  stepStation,
  unchangedStation,
} from "./stations.ts";
import type { Wiring } from "./wiring.ts";

const identity = "agent-content-studio.meme-look";

export function conceptLook(wiring: Wiring, catalogue: Catalogue) {
  return command({
    identity,
    route: ["meme", "look"],
    summary:
      "Look up one meme Run by its key: its state, its cost, where its picture is, and any cause with its repair. Changes nothing.",
    input: { ...emptyInput, arguments: [runArgument] },
    capabilities: {},
    stations: [
      unchangedStation(identity, "The Run was found and its state read."),
      runKeyStation(identity),
      runUnknownStation(identity),
      stateUnreadableStation(identity),
      conceptStudioStation(identity),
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
      const run = RunKey.parse(input.run);
      if (!run.ok)
        return refuse("DOMAIN_RUN_KEY_INVALID", `${run.cause}. ${run.repair}`);
      const found = findRun(catalogue, run.value);
      if (found.kind === "unreadable")
        return refuse("DOMAIN_STATE_UNREADABLE", found.reason);
      if (found.kind === "missing")
        return refuse(
          "DOMAIN_RUN_UNKNOWN",
          `No meme Run ${run.value.text} is in user state.`,
        );
      const { record, artifact } = found;
      if (artifact !== null) {
        const saved = artifactState(catalogue, artifact);
        return looked(
          `Run ${run.value.text} is done, and its picture is ${saved.stage}.`,
          record.askedBy,
          saved,
        );
      }
      const studio = adapterFor(wiring.ports.conceptStudio, "image Studio");
      if (!studio.ok) return refuse(studio.causeCode, studio.message);
      const answer = await stepResult(() => studio.port.look(run.value));
      if (!answer.ok) return refuse(answer.causeCode, answer.message);
      const words = stateWords(run.value, answer.value);
      return looked(
        words.message,
        record.askedBy,
        studioState(answer.value, words),
      );
    },
  });
}
