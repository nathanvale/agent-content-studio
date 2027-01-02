import { command, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import type { LensCheckKind } from "../archetype/compose.ts";
import { styleArchetypesIn } from "../archetype/rules.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import type { ImageStudioPort } from "../shared/ports.ts";
import {
  checkConceptOffLimits,
  offLimitsMessageFor,
} from "../off-limits/rules.ts";
import {
  archetypeSettingRefusalMessage,
  planArchetypeFromSettings,
} from "./archetype-settings.ts";
import {
  folderProblemNote,
  resolveAnswerPicture,
  resolveMemePlan,
} from "./meme-archetype.ts";
import { memePlanFlags, resolveImageRunStudio } from "./meme-flags.ts";
import {
  planConceptFields,
  planConceptMessage,
  planConceptsMessage,
  readPlanConcepts,
} from "./meme-plan-concepts.ts";
import type { MemePlanEntry } from "./meme-plan-concepts.ts";
import {
  resolveTryAgain,
  tryAgainState,
  type TryAgainData,
  type TryAgainPlan,
} from "./meme-plan-try-again.ts";
import { memePacksOf } from "./private-packs.ts";
import { drawProblemField, drawProblemNotice } from "./draw-problem.ts";
import { spendingPlanSummary } from "./draw-spending.ts";
import { memeDrawWithCost } from "./meme-draw.ts";
import {
  answerPictureStation,
  archetypeRefusedStation,
  conceptStation,
  handedInFlagsStation,
  imageStudioStation,
  itemRefusedStation,
  jokeRefusedStation,
  memeRunStation,
  runRecordStation,
  runUnknownStation,
} from "./meme-stations.ts";
import { readStateOffLimits } from "./off-limits-settings.ts";
import { adapterFor } from "./preflight.ts";
import type { CauseRefused } from "./preflight.ts";
import {
  packStation,
  stateUnreadableStation,
  unchangedStation,
} from "./stations.ts";
import type { Wiring } from "./wiring.ts";

const identity = "agent-content-studio.meme-make-plan";

function singlePlanMessage(input: {
  readonly data: MemePlanEntry["data"];
  readonly studioName: string | null;
  readonly styleNotice: string;
  readonly lensNotice: string;
  readonly offLimitsNotice: string;
  readonly tryAgain: TryAgainData | null;
}): string {
  const {
    data,
    studioName,
    styleNotice,
    lensNotice,
    offLimitsNotice,
    tryAgain,
  } = input;
  const answerNotice =
    data.answers === undefined
      ? ""
      : ` This is a ${data.answers.with} of ${JSON.stringify(data.answers.original)}. Keep that file where it is until the picture is saved; the tool reads only its fingerprint.`;
  const newNote =
    "new" in data && data.new ? " This choice is labelled new." : "";
  const wordsNote =
    tryAgain !== null && tryAgain.number >= 4
      ? " After three tries, consider changing the words in the Concept."
      : "";
  const earlierTryNote =
    tryAgain?.note === undefined ? "" : ` ${tryAgain.note}`;
  if ("path" in data) {
    if (tryAgain === null)
      return `Plan: Run ${data.run} takes a handed-in ${data.size} picture at ${data.path} (made with ${data.madeWith}, source type ${data.digitalSourceType}). Nothing will be sent and there is no cost.${newNote}${answerNotice}${styleNotice}${lensNotice}${offLimitsNotice} If the folder is not there yet, run the yesCommand once to create it; then save the PNG at ${data.path} and run the yesCommand again.`;
    return `Plan (try ${String(tryAgain.number)} of ${tryAgain.meme}): Run ${data.run} takes a handed-in ${data.size} picture at ${data.path} (made with ${data.madeWith}, source type ${data.digitalSourceType}). Earlier tries stay as they are. Nothing will be sent and there is no cost.${newNote}${answerNotice}${styleNotice}${lensNotice}${offLimitsNotice}${wordsNote}${earlierTryNote} Run the yesCommand once first, and only then save the PNG at ${data.path} and run the yesCommand again.`;
  }
  const studioLabel = studioName ?? "the image Studio";
  if (tryAgain === null)
    return `Plan: Run ${data.run} asks ${studioLabel} for one ${data.quality} ${data.size} picture. Estimated cost: ${String(data.cost.usCents)} US cents; the real cost is known once it is drawn.${newNote}${answerNotice}${styleNotice}${lensNotice}${offLimitsNotice} Nothing is sent until you say yes with meme make.`;
  return `Plan (try ${String(tryAgain.number)} of ${tryAgain.meme}): Run ${data.run} asks ${studioLabel} for one ${data.quality} ${data.size} picture. Earlier tries stay as they are. Estimated cost: ${String(data.cost.usCents)} US cents; the real cost is known once it is drawn.${newNote}${answerNotice}${styleNotice}${lensNotice}${offLimitsNotice}${wordsNote}${earlierTryNote} Nothing is sent until you say yes with meme make.`;
}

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

function buildPlanEntries(input: {
  readonly wiring: Wiring;
  readonly loaded: Extract<
    ReturnType<typeof readPlanConcepts>,
    { readonly ok: true }
  >["concepts"];
  readonly givenArchetypes: readonly string[] | undefined;
  readonly studio: ImageStudioPort;
  readonly imageStudio: Extract<
    ReturnType<typeof resolveImageRunStudio>,
    { readonly ok: true }
  >["imageStudio"];
  readonly askedBy: string | null;
}):
  | {
      readonly ok: true;
      readonly entries: readonly MemePlanEntry[];
      readonly styleNotice: string;
      readonly lensNotice: string;
    }
  | CauseRefused<
      | "DOMAIN_ARCHETYPE_INVALID"
      | "DOMAIN_ITEM_INVALID"
      | "DOMAIN_JOKE_INVALID"
      | "DOMAIN_ORIGINAL_UNREADABLE"
      | "DOMAIN_PACK_UNREADABLE"
    > {
  const { wiring, loaded, givenArchetypes, studio, imageStudio, askedBy } =
    input;
  const selected = planArchetypeFromSettings(wiring.stateRoot, givenArchetypes);
  if (!selected.ok) return selected;
  const { names: archetypeNames, defaultArchetype, notice } = selected;
  const archetypeArgs = archetypeNames.flatMap((name) => ["--archetype", name]);
  const packs = memePacksOf(wiring);
  const userOffLimits = readStateOffLimits(wiring.stateRoot);
  const multiple = loaded.length > 1;
  const entries: MemePlanEntry[] = [];
  let styleNotice = "";
  let lensNotice = "";
  for (const item of loaded) {
    const planned = resolveMemePlan(
      packs,
      item.run,
      item.concept,
      archetypeNames,
    );
    if (!planned.ok)
      return {
        ok: false,
        causeCode: planned.causeCode,
        message: planConceptMessage(
          multiple && isConceptRefusalCause(planned.causeCode),
          item.number,
          item.conceptPath,
          archetypeSettingRefusalMessage(
            planned.message,
            defaultArchetype,
            planned.causeCode,
          ),
        ),
      };
    const { composed, request, referenceViews } = planned;
    const answer = resolveAnswerPicture(
      wiring.workingFolder,
      item.conceptPath,
      item.concept,
      request.references,
    );
    if (!answer.ok)
      return {
        ok: false,
        causeCode: answer.causeCode,
        message: planConceptMessage(
          multiple,
          item.number,
          item.conceptPath,
          answer.message,
        ),
      };
    styleNotice = `${notice}${
      composed.style === null
        ? `${noStyleNote(packs.archetypes, packs.packs)}${folderProblemNote(packs)}`
        : ""
    }`;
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
      studio,
      imageStudio,
      offLimits,
      askedBy,
      answerPicture: answer.answerPicture,
      defaultArchetype,
    });
    const usCents =
      studio.capabilities.kind === "draw"
        ? studio.capabilities.estimateUsCents[request.size]
        : null;
    entries.push({
      number: item.number,
      conceptPath: item.conceptPath,
      caption: item.concept.caption,
      isNew: item.concept.new === true,
      usCents,
      offLimits,
      data,
    });
  }
  return { ok: true, entries, styleNotice, lensNotice };
}

function singlePlanPayload(input: {
  readonly first: MemePlanEntry;
  readonly studio: ImageStudioPort;
  readonly styleNotice: string;
  readonly lensNotice: string;
  readonly tryAgain: TryAgainData | null;
}):
  | {
      readonly ok: true;
      readonly message: string;
      readonly data:
        | MemePlanEntry["data"]
        | (MemePlanEntry["data"] & {
            readonly tryAgain: TryAgainData;
          });
    }
  | CauseRefused<"DOMAIN_HAND_IN_INVALID"> {
  const { first, studio, styleNotice, lensNotice, tryAgain } = input;
  if (!("path" in first.data) && studio.capabilities.kind !== "draw")
    return {
      ok: false,
      causeCode: "DOMAIN_HAND_IN_INVALID",
      message: "Mismatched image Studio.",
    };
  const studioName =
    studio.capabilities.kind === "draw" ? studio.capabilities.studio : null;
  const data = tryAgain === null ? first.data : { ...first.data, tryAgain };
  return {
    ok: true,
    message: singlePlanMessage({
      data: first.data,
      studioName,
      styleNotice,
      lensNotice,
      offLimitsNotice: offLimitsMessageFor(first.offLimits),
      tryAgain,
    }),
    data,
  };
}

async function planSuccessOutput(input: {
  readonly wiring: Wiring;
  readonly catalogue: Catalogue;
  readonly studio: ImageStudioPort;
  readonly entries: readonly MemePlanEntry[];
  readonly first: MemePlanEntry;
  readonly firstRun: Parameters<typeof spendingPlanSummary>[0]["draw"]["run"];
  readonly styleNotice: string;
  readonly lensNotice: string;
  readonly tryAgainPlan: TryAgainPlan | null;
}) {
  const {
    wiring,
    catalogue,
    studio,
    entries,
    first,
    firstRun,
    styleNotice,
    lensNotice,
    tryAgainPlan,
  } = input;
  const maxUsCents =
    studio.capabilities.kind === "draw"
      ? Math.max(...entries.map((entry) => entry.usCents ?? 0))
      : null;
  const spending = await spendingPlanSummary({
    wiring,
    catalogue,
    draw: memeDrawWithCost(studio, firstRun, maxUsCents),
  });
  const spendingField =
    spending.data === null ? {} : { spending: spending.data };
  const problemNotice = drawProblemNotice(studio.drawProblem);
  const problemField = drawProblemField(studio.drawProblem);
  if (entries.length > 1)
    return {
      ok: true as const,
      message: `${planConceptsMessage({ entries, studio, styleNotice, lensNotice })}${spending.notice}${problemNotice}`,
      data: {
        choices: entries.map((entry) => ({
          number: entry.number,
          concept: entry.conceptPath,
          ...entry.data,
          new: entry.isNew,
        })),
        ...spendingField,
        ...problemField,
      },
    };
  const tryAgainData =
    tryAgainPlan === null ? null : await tryAgainState(tryAgainPlan, studio);
  const single = singlePlanPayload({
    first,
    studio,
    styleNotice,
    lensNotice,
    tryAgain: tryAgainData,
  });
  if (!single.ok) return single;
  return {
    ok: true as const,
    message: `${single.message}${spending.notice}${problemNotice}`,
    data: { ...single.data, ...spendingField, ...problemField },
  };
}

export function memeMakePlan(wiring: Wiring, catalogue: Catalogue) {
  return command({
    identity,
    route: ["meme", "make", "plan"],
    summary:
      'Show the Plan for meme make (1 to 3 Concepts; with 2 or 3, at least one needs "new": true): each Run key, finished prompt, reference images, where a handed-in picture goes or what a drawing Studio would ask for, off-limits check, and the fingerprint that says yes. Changes nothing.',
    input: { ...emptyInput, options: memePlanFlags },
    capabilities: {},
    stations: [
      unchangedStation(identity, "The Plan was made."),
      conceptStation(identity),
      answerPictureStation(identity),
      archetypeRefusedStation(identity),
      itemRefusedStation(identity),
      jokeRefusedStation(identity),
      packStation(identity),
      memeRunStation(identity),
      runRecordStation(identity),
      runUnknownStation(identity),
      stateUnreadableStation(identity),
      handedInFlagsStation(identity),
      imageStudioStation(identity),
    ],
    run: async (input, context) => {
      const refuse = (
        causeCode:
          | "DOMAIN_CONCEPT_UNREADABLE"
          | "DOMAIN_ORIGINAL_UNREADABLE"
          | "DOMAIN_ARCHETYPE_INVALID"
          | "DOMAIN_ITEM_INVALID"
          | "DOMAIN_JOKE_INVALID"
          | "DOMAIN_PACK_UNREADABLE"
          | "DOMAIN_RUN_KEY_INVALID"
          | "DOMAIN_RUN_UNKNOWN"
          | "DOMAIN_RUN_USED"
          | "DOMAIN_STATE_UNREADABLE"
          | "DOMAIN_HAND_IN_INVALID"
          | "DOMAIN_ADAPTER_MISSING",
        message: string,
      ) =>
        context.result(
          { commandIdentity: identity, causeCode },
          { message, data: null, effects: unchangedEffects },
        );
      let tryAgainPlan: TryAgainPlan | null = null;
      if (input["--try-again"] !== undefined) {
        const resolvedTry = await resolveTryAgain(
          catalogue,
          input["--try-again"],
          input["--concept"].length,
        );
        if (!resolvedTry.ok)
          return refuse(resolvedTry.causeCode, resolvedTry.message);
        tryAgainPlan = resolvedTry.value;
      }
      const loaded = readPlanConcepts(
        input["--concept"],
        wiring.workingFolder,
        tryAgainPlan === null
          ? () => wiring.mint.runKey()
          : () => tryAgainPlan.nextRun,
      );
      if (!loaded.ok) return refuse(loaded.causeCode, loaded.message);
      const studio = adapterFor(wiring.ports.imageStudio, "image Studio");
      if (!studio.ok) return refuse(studio.causeCode, studio.message);
      const resolved = resolveImageRunStudio(studio.port, {
        madeWith: input["--made-with"],
        sourceType: input["--source-type"],
      });
      if (!resolved.ok) return refuse(resolved.causeCode, resolved.message);
      const built = buildPlanEntries({
        wiring,
        loaded: loaded.concepts,
        givenArchetypes: input["--archetype"],
        studio: studio.port,
        imageStudio: resolved.imageStudio,
        askedBy: tryAgainPlan?.askedBy ?? null,
      });
      if (!built.ok) return refuse(built.causeCode, built.message);
      const { entries, styleNotice, lensNotice } = built;
      const first = entries[0];
      const firstConcept = loaded.concepts[0];
      if (first === undefined || firstConcept === undefined)
        return refuse("DOMAIN_CONCEPT_UNREADABLE", "No Concept was given.");
      const rendered = await planSuccessOutput({
        wiring,
        catalogue,
        studio: studio.port,
        entries,
        first,
        firstRun: firstConcept.run,
        styleNotice,
        lensNotice,
        tryAgainPlan,
      });
      if (!rendered.ok) return refuse(rendered.causeCode, rendered.message);
      return context.result(
        {
          commandIdentity: identity,
          causeCode: "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
        },
        {
          message: rendered.message,
          data: rendered.data,
          effects: unchangedEffects,
        },
      );
    },
  });
}
