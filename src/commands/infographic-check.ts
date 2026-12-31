import { command, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import { artifactIn } from "../catalogue/catalogue.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import { checkBriefFor } from "../infographic/check-brief.ts";
import { artifactKeyArgument } from "./artifact-plan.ts";
import { infographicEndingText } from "./infographic-ending.ts";
import { savedInfographic } from "./infographic-final.ts";
import { promoteWords } from "./infographic-promote.ts";
import {
  infographicFinalStation,
  infographicOnlyStation,
} from "./infographic-stations.ts";
import {
  artifactUnknownStation,
  stateUnreadableStation,
  unchangedStation,
} from "./stations.ts";

const identity = "agent-content-studio.infographic-check";

export function infographicCheck(catalogue: Catalogue) {
  return command({
    identity,
    route: ["infographic", "check"],
    summary:
      "Print the Check brief for an infographic that waits for your yes: the picture, the text to compare it with, and what to look for. Changes nothing.",
    input: { ...emptyInput, arguments: [artifactKeyArgument] },
    capabilities: {},
    stations: [
      unchangedStation(identity, "The Check brief was built."),
      artifactUnknownStation(identity),
      infographicOnlyStation(identity),
      infographicFinalStation(identity),
      stateUnreadableStation(identity),
    ],
    run: (input, context) => {
      const words = promoteWords(catalogue, input.artifact);
      const refuse = (
        causeCode:
          | "DOMAIN_ARTIFACT_UNKNOWN"
          | "DOMAIN_INFOGRAPHIC_REFUSED"
          | "DOMAIN_STATE_UNREADABLE",
        message: string,
      ) =>
        context.result(
          { commandIdentity: identity, causeCode },
          {
            message: words.refused(message),
            data: null,
            effects: unchangedEffects,
          },
        );
      const found = artifactIn(catalogue, input.artifact);
      if (!found.ok) return refuse(found.causeCode, found.message);
      const { artifact } = found;
      const key = artifact.key.text;
      if (artifact.kind !== "infographic")
        return refuse(
          "DOMAIN_INFOGRAPHIC_REFUSED",
          `${key} is not an infographic, and only an infographic has a Check brief.`,
        );
      if (artifact.stage === "final")
        return context.result(
          { commandIdentity: identity, causeCode: "DOMAIN_INFOGRAPHIC_FINAL" },
          {
            message: infographicEndingText(
              {
                name: artifact.provenance.keyMessage,
                picture: catalogue.imagePath(artifact.key, "final"),
                studio: artifact.provenance.studio,
              },
              { kind: "kept", note: "" },
            ),
            data: null,
            effects: unchangedEffects,
          },
        );
      const saved = savedInfographic(catalogue, artifact);
      if (!saved.ok) return refuse(saved.causeCode, saved.message);
      const { keyMessage, outline, sourceName } = artifact.provenance;
      return context.result(
        {
          commandIdentity: identity,
          causeCode: "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
        },
        {
          message: `Infographic ${JSON.stringify(keyMessage)}. Picture: ${saved.imagePath}. Give this Check brief to an agent that did not write the Outline. What it finds is a warning, never a refusal. Next: run artifact promote plan ${key} --description with the written description it writes.`,
          data: {
            artifact: key,
            ...checkBriefFor({
              keyMessage,
              picture: saved.imagePath,
              outline,
              note: { name: sourceName, text: saved.noteText },
            }),
          },
          effects: unchangedEffects,
        },
      );
    },
  });
}
