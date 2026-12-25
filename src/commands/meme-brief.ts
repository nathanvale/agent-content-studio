import { command, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import { buildJokeBrief } from "../archetype/brief.ts";
import { resolveArchetypeNames } from "./meme-archetype.ts";
import { briefArchetypeFlag } from "./meme-flags.ts";
import { briefArchetypeRefusedStation } from "./meme-stations.ts";
import { packStation, unchangedStation } from "./stations.ts";
import type { Wiring } from "./wiring.ts";

const identity = "agent-content-studio.meme-brief";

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
      const brief = buildJokeBrief(
        composed.composed,
        wiring.archetypes,
        wiring.packs,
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
          message: `Joke brief for ${names}: write 3 Concepts, each in its own JSON file. Ask a fresh reader who sees only the caption and the scene to say what the joke is (a miss is a warning, never a refusal).`,
          data: brief.value,
          effects: unchangedEffects,
        },
      );
    },
  });
}
