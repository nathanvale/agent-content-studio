import { command, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import { buildJokeBrief } from "../archetype/brief.ts";
import { briefOffLimitsOf } from "../off-limits/rules.ts";
import type { OffLimitsBriefState } from "../off-limits/rules.ts";
import { resolveArchetypeNames } from "./meme-archetype.ts";
import { briefArchetypeFlag } from "./meme-flags.ts";
import { briefArchetypeRefusedStation } from "./meme-stations.ts";
import { readStateOffLimits } from "./off-limits-settings.ts";
import { packStation, unchangedStation } from "./stations.ts";
import type { Wiring } from "./wiring.ts";

const identity = "agent-content-studio.meme-brief";

function offLimitsBriefNote(state: OffLimitsBriefState): string {
  switch (state.status) {
    case "set":
      return "An off-limits list is set.";
    case "not-set":
      return "No off-limits list is set.";
    case "not-readable":
      return `The off-limits list is not readable (${state.reason}); repair ${state.path}.`;
    default: {
      const unhandled: never = state;
      return unhandled;
    }
  }
}

export function memeBrief(wiring: Wiring) {
  return command({
    identity,
    route: ["meme", "brief"],
    summary:
      "Print the Joke brief for one or more Archetypes: Lenses, rules, examples, items with meanings, the Warmth rule, and Concept shape. Changes nothing.",
    input: { ...emptyInput, options: [briefArchetypeFlag] },
    capabilities: {},
    stations: [
      unchangedStation(identity, "The Joke brief was built."),
      briefArchetypeRefusedStation(identity),
      packStation(identity),
    ],
    run: (input, context) => {
      const refuse = (
        causeCode: "DOMAIN_ARCHETYPE_INVALID" | "DOMAIN_PACK_UNREADABLE",
        message: string,
      ) =>
        context.result(
          { commandIdentity: identity, causeCode },
          { message, data: null, effects: unchangedEffects },
        );
      const composed = resolveArchetypeNames(
        wiring,
        input["--archetype"],
        "required",
      );
      if (!composed.ok) return refuse(composed.causeCode, composed.message);
      const offLimits = briefOffLimitsOf(
        readStateOffLimits(wiring.stateRoot),
        composed.composed.offLimits,
      );
      const brief = buildJokeBrief(
        composed.composed,
        wiring.archetypes,
        wiring.packs,
        offLimits,
      );
      if (!brief.ok)
        return refuse(
          brief.kind === "pack"
            ? "DOMAIN_PACK_UNREADABLE"
            : "DOMAIN_ARCHETYPE_INVALID",
          `${brief.cause}. ${brief.repair}`,
        );
      const names = brief.value.archetypes
        .map((entry) => entry.name)
        .join(", ");
      return context.result(
        {
          commandIdentity: identity,
          causeCode: "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
        },
        {
          message: `Joke brief for ${names}: write 3 Concepts, each in its own JSON file, then pass every file to one meme make plan. Ask a fresh reader who sees only the caption and the scene to say what the joke is (a miss is a warning, never a refusal). ${offLimitsBriefNote(offLimits)}`,
          data: brief.value,
          effects: unchangedEffects,
        },
      );
    },
  });
}
