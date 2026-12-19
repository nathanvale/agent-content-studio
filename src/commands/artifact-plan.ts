import { command, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import { draftProfile } from "../settings/rules.ts";
import type { Catalogue } from "./catalogue.ts";
import { previewSource, sourceFlag } from "./make-flags.ts";
import { findPreview } from "./promote-checks.ts";
import {
  artifactUnknownStation,
  unchangedStation,
  notPreviewStation,
  packStation,
  sourceStation,
  stateUnreadableStation,
} from "./stations.ts";
import type { Wiring } from "./wiring.ts";

const makeIdentity = "agent-content-studio.artifact-make-plan";
const promoteIdentity = "agent-content-studio.artifact-promote-plan";

export const artifactKeyArgument = {
  name: "id",
  summary: "The Artifact ID that state report lists.",
  required: true,
  value: {
    kind: "string",
    minLength: 1,
    maxLength: 80,
    choices: null,
    pattern: null,
  },
} as const;

export function artifactMakePlan(wiring: Wiring) {
  return command({
    identity: makeIdentity,
    route: ["artifact", "make", "plan"],
    summary:
      "Show the Plan for artifact make: the resolved Settings with each source Layer, and the Studio Job it would spend. Changes nothing.",
    input: { ...emptyInput, options: [sourceFlag] },
    capabilities: {},
    stations: [
      unchangedStation(makeIdentity, "The Plan was resolved."),
      sourceStation(makeIdentity),
      packStation(makeIdentity),
    ],
    run: (input, context) => {
      const refuse = (
        causeCode: "DOMAIN_SOURCE_UNREADABLE" | "DOMAIN_PACK_UNREADABLE",
        message: string,
      ) =>
        context.result(
          { commandIdentity: makeIdentity, causeCode },
          { message, data: null, effects: unchangedEffects },
        );
      const inputs = previewSource(input["--source"], wiring);
      if (!inputs.ok) return refuse(inputs.causeCode, inputs.message);
      const { source, settings } = inputs;
      return context.result(
        {
          commandIdentity: makeIdentity,
          causeCode: "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
        },
        {
          message: `Plan: one Studio Job makes a Preview of ${source.name} under the ${draftProfile.name} Profile.`,
          data: {
            source: { name: source.name, sha256: source.sha256 },
            settings,
            studioCalls: ["create one audio Job", "wait for the Job"],
            quota: { studioJobs: 1 },
          },
          effects: unchangedEffects,
        },
      );
    },
  });
}

export function artifactPromotePlan(wiring: Wiring, catalogue: Catalogue) {
  return command({
    identity: promoteIdentity,
    route: ["artifact", "promote", "plan"],
    summary:
      "Show the Plan for artifact promote: the Settings resolved again without the draft Profile, the Studio Job and the Keep package. Changes nothing.",
    input: { ...emptyInput, arguments: [artifactKeyArgument] },
    capabilities: {},
    stations: [
      unchangedStation(promoteIdentity, "The Plan was resolved."),
      artifactUnknownStation(promoteIdentity),
      notPreviewStation(promoteIdentity),
      stateUnreadableStation(promoteIdentity),
      packStation(promoteIdentity),
    ],
    run: (input, context) => {
      const checked = findPreview(catalogue, wiring.packs, input.id);
      if (!checked.ok)
        return context.result(
          { commandIdentity: promoteIdentity, causeCode: checked.causeCode },
          { message: checked.message, data: null, effects: unchangedEffects },
        );
      const { id, settings } = checked;
      return context.result(
        {
          commandIdentity: promoteIdentity,
          causeCode: "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
        },
        {
          message: `Plan: one Studio Job makes ${id.text} final, then the Keep Port keeps its package.`,
          data: {
            artifact: id.text,
            settings,
            studioCalls: ["create one audio Job", "wait for the Job"],
            keepCalls: ["put one package of the audio, Source and Provenance"],
            quota: { studioJobs: 1 },
          },
          effects: unchangedEffects,
        },
      );
    },
  });
}
