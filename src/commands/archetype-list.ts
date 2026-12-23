import { command, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import { inspectArchetypes } from "../archetype/list.ts";
import { unchangedStation } from "./stations.ts";
import type { Wiring } from "./wiring.ts";

const identity = "agent-content-studio.archetype-list";

export function archetypeList(wiring: Wiring) {
  return command({
    identity,
    route: ["archetype", "list"],
    summary:
      "List built-in Archetypes a meme can use, with each version, summary, Packs, and items a Concept may name. Changes nothing.",
    input: emptyInput,
    capabilities: {},
    stations: [unchangedStation(identity, "The Archetypes were listed.")],
    run: (_input, context) => {
      const listed = inspectArchetypes(wiring.archetypes, wiring.packs);
      const count = listed.archetypes.length;
      const brokenCount = listed.broken.length;
      const names = listed.archetypes.map((entry) => entry.name).join(", ");
      const brokenNote =
        brokenCount === 0
          ? ""
          : ` ${String(brokenCount)} broken (${listed.broken.map((entry) => entry.name).join(", ")}).`;
      const message =
        count === 0
          ? `No built-in Archetypes available.${brokenNote}`
          : `${String(count)} Archetypes: ${names}.${brokenNote}`;
      return context.result(
        {
          commandIdentity: identity,
          causeCode: "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
        },
        {
          message,
          data: listed,
          effects: unchangedEffects,
        },
      );
    },
  });
}
