import { command, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import { inspectArchetypes } from "../archetype/list.ts";
import { folderProblemNote } from "./meme-archetype.ts";
import { memePacksOf } from "./private-packs.ts";
import type { MemePacks } from "./private-packs.ts";
import { unchangedStation } from "./stations.ts";
import type { Wiring } from "./wiring.ts";

const identity = "agent-content-studio.archetype-list";

function privateFolderState({ folderProblem, privatePacks }: MemePacks) {
  if (folderProblem !== null)
    return {
      status: "not-used" as const,
      cause: folderProblem.cause,
      repair: folderProblem.repair,
    };
  return privatePacks === null
    ? { status: "not-set" as const }
    : { status: "read" as const, notInUse: privatePacks.notInUse };
}

export function archetypeList(wiring: Wiring) {
  return command({
    identity,
    route: ["archetype", "list"],
    summary:
      "List the Archetypes a meme can use, built in or in your private folder, with each version, summary, Packs, and items a Concept may name. Changes nothing.",
    input: emptyInput,
    capabilities: {},
    stations: [unchangedStation(identity, "The Archetypes were listed.")],
    run: (_input, context) => {
      const packs = memePacksOf(wiring);
      const listed = inspectArchetypes(packs.archetypes, packs.packs);
      const count = listed.archetypes.length;
      const brokenCount = listed.broken.length;
      const names = listed.archetypes.map((entry) => entry.name).join(", ");
      const brokenNote =
        brokenCount === 0
          ? ""
          : ` ${String(brokenCount)} broken (${listed.broken.map((entry) => entry.name).join(", ")}).`;
      const packNote =
        listed.brokenPacks.length === 0
          ? ""
          : ` Private Packs that cannot be used: ${listed.brokenPacks.map(({ reference }) => reference).join(", ")}.`;
      const older =
        packs.privatePacks === null
          ? []
          : Object.values(packs.privatePacks.notInUse).flat();
      const olderNote =
        older.length === 0 ? "" : ` Not in use: ${older.join(", ")}.`;
      const notes = `${brokenNote}${packNote}${olderNote}${folderProblemNote(packs)}`;
      const message =
        count === 0
          ? `No Archetypes available.${notes}`
          : `${String(count)} Archetypes: ${names}.${notes}`;
      return context.result(
        {
          commandIdentity: identity,
          causeCode: "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
        },
        {
          message,
          data: {
            ...listed,
            privateFolder: privateFolderState(packs),
          },
          effects: unchangedEffects,
        },
      );
    },
  });
}
