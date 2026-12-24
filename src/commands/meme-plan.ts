import { command, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import type { LensCheckKind } from "../archetype/compose.ts";
import { styleArchetypesIn } from "../archetype/rules.ts";
import {
  checkConceptOffLimits,
  offLimitsMessageFor,
} from "../off-limits/rules.ts";
import { archetypeNamesOf, resolveMemePlan } from "./meme-archetype.ts";
import { memePlanFlags, resolveImageRunStudio } from "./meme-flags.ts";
import {
  planConceptFields,
  planConceptMessage,
  planConceptsMessage,
  readPlanConcepts,
} from "./meme-plan-concepts.ts";
import type { MemePlanEntry } from "./meme-plan-concepts.ts";
import {
  archetypeRefusedStation,
  conceptStation,
  handedInFlagsStation,
  imageStudioStation,
  itemRefusedStation,
  jokeRefusedStation,
  memeRunStation,
} from "./meme-stations.ts";
import { readStateOffLimits } from "./off-limits-settings.ts";
import { adapterFor } from "./preflight.ts";
import { packStation, unchangedStation } from "./stations.ts";
import type { Wiring } from "./wiring.ts";

const identity = "agent-content-studio.meme-make-plan";

function noStyleNote(
  archetypes: readonly unknown[],
  packs: readonly unknown[],
): string {
  const names = styleArchetypesIn(archetypes, packs);
  return names.length === 0
    ? " No style was picked."
    : ` No style was picked. Available Archetypes: ${names.join(", ")}.`;
}

function lensCheckNote(kind: LensCheckKind): string {
  switch (kind) {
    case "none":
      return " No Lens was picked, so the joke was not checked.";
    case "delivery":
      return " Checked: the joke note's parts and the caption's word count.";
    case "delivery-and-trick":
      return " Checked: the joke note's parts, the caption's word count and the phrase.";
    default: {
      const unhandled: never = kind;
      return unhandled;
    }
  }
}

function isConceptRefusalCause(
  causeCode:
    | "DOMAIN_ARCHETYPE_INVALID"
    | "DOMAIN_PACK_UNREADABLE"
    | "DOMAIN_ITEM_INVALID"
    | "DOMAIN_JOKE_INVALID",
): boolean {
  switch (causeCode) {
    case "DOMAIN_ITEM_INVALID":
    case "DOMAIN_JOKE_INVALID":
      return true;
    case "DOMAIN_ARCHETYPE_INVALID":
    case "DOMAIN_PACK_UNREADABLE":
      return false;
    default: {
      const unhandled: never = causeCode;
      return unhandled;
    }
  }
}

export function memeMakePlan(wiring: Wiring) {
  return command({
    identity,
    route: ["meme", "make", "plan"],
    summary:
      "Show the Plan for meme make (1 to 3 Concepts): each Run key, finished prompt, reference images, where a handed-in picture goes or what a drawing Studio would ask for, off-limits check, and the fingerprint that says yes. Changes nothing.",
    input: { ...emptyInput, options: memePlanFlags },
    capabilities: {},
    stations: [
      unchangedStation(identity, "The Plan was made."),
      conceptStation(identity),
      archetypeRefusedStation(identity),
      itemRefusedStation(identity),
      jokeRefusedStation(identity),
      packStation(identity),
      memeRunStation(identity),
      handedInFlagsStation(identity),
      imageStudioStation(identity),
    ],
    run: (input, context) => {
      const refuse = (
        causeCode:
          | "DOMAIN_CONCEPT_UNREADABLE"
          | "DOMAIN_ARCHETYPE_INVALID"
          | "DOMAIN_ITEM_INVALID"
          | "DOMAIN_JOKE_INVALID"
          | "DOMAIN_PACK_UNREADABLE"
          | "DOMAIN_RUN_KEY_INVALID"
          | "DOMAIN_HAND_IN_INVALID"
          | "DOMAIN_ADAPTER_MISSING",
        message: string,
      ) =>
        context.result(
          { commandIdentity: identity, causeCode },
          { message, data: null, effects: unchangedEffects },
        );
      const loaded = readPlanConcepts(
        input["--concept"],
        wiring.workingFolder,
        () => wiring.mint.runKey(),
      );
      if (!loaded.ok) return refuse(loaded.causeCode, loaded.message);
      const studio = adapterFor(wiring.ports.imageStudio, "image Studio");
      if (!studio.ok) return refuse(studio.causeCode, studio.message);
      const resolved = resolveImageRunStudio(studio.port, {
        madeWith: input["--made-with"],
        sourceType: input["--source-type"],
      });
      if (!resolved.ok) return refuse(resolved.causeCode, resolved.message);
      const archetypeNames = archetypeNamesOf(input["--archetype"]);
      const archetypeArgs = archetypeNames.flatMap((name) => [
        "--archetype",
        name,
      ]);
      const userOffLimits = readStateOffLimits(wiring.stateRoot);
      const multiple = loaded.concepts.length > 1;
      const entries: MemePlanEntry[] = [];
      let styleNotice = "";
      let lensNotice = "";
      for (const item of loaded.concepts) {
        const planned = resolveMemePlan(
          wiring,
          item.run,
          item.concept,
          archetypeNames,
        );
        if (!planned.ok)
          return refuse(
            planned.causeCode,
            planConceptMessage(
              multiple && isConceptRefusalCause(planned.causeCode),
              item.number,
              item.conceptPath,
              planned.message,
            ),
          );
        const { composed, request, referenceViews } = planned;
        styleNotice =
          composed.style === null
            ? noStyleNote(wiring.archetypes, wiring.packs)
            : "";
        lensNotice = lensCheckNote(composed.lensCheck);
        const offLimits = checkConceptOffLimits(
          item.concept,
          userOffLimits,
          composed.offLimits,
        );
        const data = planConceptFields({
          conceptPath: item.conceptPath,
          concept: item.concept,
          composed,
          request,
          referenceViews,
          archetypeArgs,
          studio: studio.port,
          imageStudio: resolved.imageStudio,
          offLimits,
        });
        const usCents =
          studio.port.capabilities.kind === "draw"
            ? studio.port.capabilities.estimateUsCents[request.size]
            : null;
        entries.push({
          number: item.number,
          conceptPath: item.conceptPath,
          caption: item.concept.caption,
          usCents,
          offLimits,
          data,
        });
      }
      const first = entries[0];
      if (first === undefined)
        return refuse("DOMAIN_CONCEPT_UNREADABLE", "No Concept was given.");
      if (multiple) {
        return context.result(
          {
            commandIdentity: identity,
            causeCode: "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
          },
          {
            message: planConceptsMessage({
              entries,
              studio: studio.port,
              styleNotice,
              lensNotice,
            }),
            data: {
              choices: entries.map((entry) => ({
                number: entry.number,
                concept: entry.conceptPath,
                ...entry.data,
              })),
            },
            effects: unchangedEffects,
          },
        );
      }
      const offLimitsNotice = offLimitsMessageFor(first.offLimits);
      if ("path" in first.data) {
        return context.result(
          {
            commandIdentity: identity,
            causeCode: "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
          },
          {
            message: `Plan: Run ${first.data.run} takes a handed-in ${first.data.size} picture at ${first.data.path} (made with ${first.data.madeWith}, source type ${first.data.digitalSourceType}). Nothing will be sent and there is no cost.${styleNotice}${lensNotice}${offLimitsNotice} If the folder is not there yet, run the yesCommand once to create it; then save the PNG at ${first.data.path} and run the yesCommand again.`,
            data: first.data,
            effects: unchangedEffects,
          },
        );
      }
      if (studio.port.capabilities.kind !== "draw")
        return refuse("DOMAIN_HAND_IN_INVALID", "Mismatched image Studio.");
      return context.result(
        {
          commandIdentity: identity,
          causeCode: "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
        },
        {
          message: `Plan: Run ${first.data.run} asks ${studio.port.capabilities.studio} for one ${first.data.quality} ${first.data.size} picture. Estimated cost: ${String(first.data.cost.usCents)} US cents; the real cost is known once it is drawn.${styleNotice}${lensNotice}${offLimitsNotice} Nothing is sent until you say yes with meme make.`,
          data: first.data,
          effects: unchangedEffects,
        },
      );
    },
  });
}
