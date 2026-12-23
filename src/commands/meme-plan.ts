import { command, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import { requestJson } from "../concept/rules.ts";
import { conceptFlag, requestFrom } from "./meme-flags.ts";
import {
  conceptStation,
  imageStudioStation,
  memeRunStation,
} from "./meme-stations.ts";
import { adapterFor } from "./preflight.ts";
import { unchangedStation } from "./stations.ts";
import type { Wiring } from "./wiring.ts";

const identity = "agent-content-studio.meme-make-plan";

export function memeMakePlan(wiring: Wiring) {
  return command({
    identity,
    route: ["meme", "make", "plan"],
    summary:
      "Show the Plan for meme make: the exact request a Concept makes, its estimated cost and the fingerprint that says yes to it. Changes nothing.",
    input: { ...emptyInput, options: [conceptFlag] },
    capabilities: {},
    stations: [
      unchangedStation(identity, "The Plan was made."),
      conceptStation(identity),
      memeRunStation(identity),
      imageStudioStation(identity),
    ],
    run: (input, context) => {
      const refuse = (
        causeCode:
          | "DOMAIN_CONCEPT_UNREADABLE"
          | "DOMAIN_RUN_KEY_INVALID"
          | "DOMAIN_ADAPTER_MISSING",
        message: string,
      ) =>
        context.result(
          { commandIdentity: identity, causeCode },
          { message, data: null, effects: unchangedEffects },
        );
      const concept = input["--concept"];
      const found = requestFrom(
        wiring.mint.runKey(),
        concept,
        wiring.workingFolder,
      );
      if (!found.ok) return refuse(found.causeCode, found.message);
      const studio = adapterFor(wiring.ports.imageStudio, "image Studio");
      if (!studio.ok) return refuse(studio.causeCode, studio.message);
      const { request, requestSha256 } = found;
      const { capabilities } = studio.port;
      const usCents = capabilities.estimateUsCents[request.size];
      const run = request.run.text;
      return context.result(
        {
          commandIdentity: identity,
          causeCode: "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
        },
        {
          message: `Plan: Run ${run} asks ${capabilities.studio} for one ${request.quality} ${request.size} picture. Estimated cost: ${String(usCents)} US cents; the real cost is known once it is drawn. Nothing is sent until you say yes with meme make.`,
          data: {
            run,
            request: requestJson(request),
            fingerprint: requestSha256,
            cost: { kind: "estimate", usCents },
            yesCommand: [
              "meme",
              "make",
              "--concept",
              concept,
              "--run",
              run,
              "--yes",
              requestSha256,
            ],
          },
          effects: unchangedEffects,
        },
      );
    },
  });
}
