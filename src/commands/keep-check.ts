import { command, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import type { Catalogue } from "../catalogue/catalogue.ts";
import {
  keepCheckCounts,
  keepCheckMessage,
  keepRecordPlan,
} from "../keep/check-rules.ts";
import { keepCheckFor } from "./keep-check-for.ts";
import {
  adapterStation,
  keepRefusedStation,
  stateUnreadableStation,
  unchangedStation,
} from "./stations.ts";
import type { Wiring } from "./wiring.ts";

const identity = "agent-content-studio.keep-check";

export function keepCheck(wiring: Wiring, catalogue: Catalogue) {
  return command({
    identity,
    route: ["keep", "check"],
    summary:
      "Check every final Artifact's saved Keep copy against the catalogue without downloading files or changing anything.",
    input: emptyInput,
    capabilities: { programs: true },
    stations: [
      unchangedStation(identity, "The saved Keep copies were checked."),
      adapterStation(identity),
      keepRefusedStation(identity),
      stateUnreadableStation(identity),
    ],
    run: async (_input, context) => {
      const checked = await keepCheckFor(
        wiring.ports.keep,
        (request) => context.programs.inspect(request),
        catalogue,
      );
      if (!checked.ok)
        return context.result(
          { commandIdentity: identity, causeCode: checked.causeCode },
          { message: checked.message, data: null, effects: unchangedEffects },
        );
      const counts = keepCheckCounts(checked.rows);
      const plan = keepRecordPlan(checked.rows);
      const entries = checked.rows.map((row) => ({
        artifact: row.artifact,
        state: row.state,
        paths: row.paths,
        place: row.place,
        cause: row.cause,
        repair: row.repair,
      }));
      return context.result(
        {
          commandIdentity: identity,
          causeCode: "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
        },
        {
          message: keepCheckMessage(counts, plan, checked.rows),
          data: {
            entries,
            counts,
            toRecord: plan?.entries ?? [],
            fingerprint: plan?.fingerprint ?? null,
            yesCommand: plan?.yesCommand ?? null,
          },
          effects: unchangedEffects,
        },
      );
    },
  });
}
