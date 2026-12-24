import { command, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import type { LensCheckKind } from "../archetype/compose.ts";
import { styleArchetypesIn } from "../archetype/rules.ts";
import { planSha256Of, requestJson } from "../concept/rules.ts";
import { handedInPathFor } from "../handed-in/image-studio.ts";
import {
  archetypeNamesOf,
  memePlanFields,
  resolveMemePlan,
} from "./meme-archetype.ts";
import {
  conceptFrom,
  memePlanFlags,
  resolveImageRunStudio,
} from "./meme-flags.ts";
import {
  archetypeRefusedStation,
  conceptStation,
  handedInFlagsStation,
  imageStudioStation,
  itemRefusedStation,
  jokeRefusedStation,
  memeRunStation,
} from "./meme-stations.ts";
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

export function memeMakePlan(wiring: Wiring) {
  return command({
    identity,
    route: ["meme", "make", "plan"],
    summary:
      "Show the Plan for meme make: the Run key, finished prompt, reference images, where a handed-in picture goes or what a drawing Studio would ask for, and the fingerprint that says yes. Changes nothing.",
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
      const conceptPath = input["--concept"];
      const archetypeNames = archetypeNamesOf(input["--archetype"]);
      const found = conceptFrom(
        wiring.mint.runKey(),
        conceptPath,
        wiring.workingFolder,
      );
      if (!found.ok) return refuse(found.causeCode, found.message);
      const studio = adapterFor(wiring.ports.imageStudio, "image Studio");
      if (!studio.ok) return refuse(studio.causeCode, studio.message);
      const resolved = resolveImageRunStudio(studio.port, {
        madeWith: input["--made-with"],
        sourceType: input["--source-type"],
      });
      if (!resolved.ok) return refuse(resolved.causeCode, resolved.message);
      const planned = resolveMemePlan(
        wiring,
        found.run,
        found.concept,
        archetypeNames,
      );
      if (!planned.ok) return refuse(planned.causeCode, planned.message);
      const { concept } = found;
      const { composed, request, referenceViews } = planned;
      const { imageStudio } = resolved;
      const fingerprint = planSha256Of(request, imageStudio, {
        archetypes: composed.settings.archetypes,
        packs: composed.settings.packs,
        items: composed.items,
        joke: concept.joke,
      });
      const run = request.run.text;
      const archetypeArgs = archetypeNames.flatMap((name) => [
        "--archetype",
        name,
      ]);
      const styleNotice =
        composed.style === null
          ? noStyleNote(wiring.archetypes, wiring.packs)
          : "";
      const lensNotice = lensCheckNote(composed.lensCheck);
      if (
        studio.port.capabilities.kind === "hand-in" &&
        imageStudio.kind === "hand-in"
      ) {
        const path = handedInPathFor(
          studio.port.capabilities.folder,
          request.run,
        );
        const yesCommand = [
          "meme",
          "make",
          "--concept",
          conceptPath,
          ...archetypeArgs,
          "--run",
          run,
          "--yes",
          fingerprint,
          "--made-with",
          imageStudio.madeWith,
          "--source-type",
          imageStudio.digitalSourceType,
        ];
        return context.result(
          {
            commandIdentity: identity,
            causeCode: "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
          },
          {
            message: `Plan: Run ${run} takes a handed-in ${concept.size} picture at ${path} (made with ${imageStudio.madeWith}, source type ${imageStudio.digitalSourceType}). Nothing will be sent and there is no cost.${styleNotice}${lensNotice} If the folder is not there yet, run the yesCommand once to create it; then save the PNG at ${path} and run the yesCommand again.`,
            data: {
              ...memePlanFields({
                run,
                concept,
                composed,
                referenceViews,
                fingerprint,
                yesCommand,
              }),
              path,
              madeWith: imageStudio.madeWith,
              digitalSourceType: imageStudio.digitalSourceType,
              cost: null,
            },
            effects: unchangedEffects,
          },
        );
      }
      if (studio.port.capabilities.kind !== "draw")
        return refuse("DOMAIN_HAND_IN_INVALID", "Mismatched image Studio.");
      const { capabilities } = studio.port;
      const usCents = capabilities.estimateUsCents[request.size];
      const yesCommand = [
        "meme",
        "make",
        "--concept",
        conceptPath,
        ...archetypeArgs,
        "--run",
        run,
        "--yes",
        fingerprint,
      ];
      return context.result(
        {
          commandIdentity: identity,
          causeCode: "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
        },
        {
          message: `Plan: Run ${run} asks ${capabilities.studio} for one ${request.quality} ${request.size} picture. Estimated cost: ${String(usCents)} US cents; the real cost is known once it is drawn.${styleNotice}${lensNotice} Nothing is sent until you say yes with meme make.`,
          data: {
            ...memePlanFields({
              run,
              concept,
              composed,
              referenceViews,
              fingerprint,
              yesCommand,
            }),
            request: requestJson(request),
            cost: { kind: "estimate", usCents },
          },
          effects: unchangedEffects,
        },
      );
    },
  });
}
