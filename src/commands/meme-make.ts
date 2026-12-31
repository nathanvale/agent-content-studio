import type { RunKey } from "../artifact/rules.ts";
import { changing, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import type { stateAddon } from "agent-cli-kernel/addons/state";
import { ArtifactKey } from "../artifact/rules.ts";
import { parseMemeRun } from "../artifact/run-numbers.ts";
import type { MemeImageRecord } from "../catalogue/artifact-record.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import { planTextOf } from "../concept/rules.ts";
import { storedMemeAnswerOf } from "../handed-in/answer-picture.ts";
import { sha256Of } from "../keep/rules.ts";
import { keepEnding, causeFrom, stateText } from "./change-ending.ts";
import { resolveAnswerPicture, resolveMemePlan } from "./meme-archetype.ts";
import { memePacksOf } from "./private-packs.ts";
import { endMakeChange } from "./end-change.ts";
import {
  conceptFrom,
  memeMakeConstraints,
  memeMakeFlags,
  resolveImageRunStudio,
} from "./meme-flags.ts";
import { runMeme, runBlock } from "./meme-run.ts";
import type { MemeEnding } from "./meme-run.ts";
import {
  preflightDrawSpending,
  spendingMessageAfterMake,
} from "./draw-spending.ts";
import { memeDraw } from "./meme-draw.ts";
import { artifactState } from "./meme-state.ts";
import {
  answerText,
  isWaiting,
  nothingByCommand,
  partialOutcome,
  previewMessage,
  makeAgain,
  stoppedText,
  partialText,
  unknownOutcome,
} from "./meme-make-text.ts";
import {
  spendingRefusedStation,
  spendingUnreadableStation,
} from "./spending-stations.ts";
import {
  answerPictureStation,
  archetypeRefusedStation,
  conceptStation,
  endChangeStation,
  handedInFlagsStation,
  handedInImageStation,
  imageStudioStation,
  itemRefusedStation,
  jokeRefusedStation,
  memeRunStation,
  memeEndingStations,
  runLabelStation,
  runUnknownStation,
  runRecordStation,
  requestRefusedStation,
} from "./meme-stations.ts";
import { adapterFor, coordinationCause } from "./preflight.ts";
import type { CauseRefused } from "./preflight.ts";
import {
  coordinationStations,
  packStation,
  partialStation,
  stateUnreadableStation,
  stepStation,
  successStation,
} from "./stations.ts";
import type { Wiring } from "./wiring.ts";

const identity = "agent-content-studio.meme-make";
const makeEffects = [
  "image.ask",
  "meme.begin",
  "record.preview",
  "spending.reserve",
  "spending.settle",
] as const;

type ReadyToAsk =
  | (Pick<
      Parameters<typeof runMeme>[1],
      | "studio"
      | "imageStudio"
      | "composed"
      | "request"
      | "requestSha256"
      | "yes"
      | "conceptBytes"
      | "answerPicture"
    > & { readonly ok: true })
  | CauseRefused<
      | "DOMAIN_CONCEPT_UNREADABLE"
      | "DOMAIN_ORIGINAL_UNREADABLE"
      | "DOMAIN_ARCHETYPE_INVALID"
      | "DOMAIN_ITEM_INVALID"
      | "DOMAIN_JOKE_INVALID"
      | "DOMAIN_PACK_UNREADABLE"
      | "DOMAIN_RUN_KEY_INVALID"
      | "DOMAIN_HAND_IN_INVALID"
      | "DOMAIN_YES_MISMATCH"
      | "DOMAIN_ADAPTER_MISSING"
      | "DOMAIN_RUN_USED"
      | "DOMAIN_RUN_LABEL_CHANGED"
      | "DOMAIN_STATE_UNREADABLE"
      | "DOMAIN_IMAGE_EARLY"
      | "DOMAIN_SPENDING_REFUSED"
      | "DOMAIN_SPENDING_UNREADABLE"
      | "DOMAIN_CHANGE_HELD"
    >;

function hasStarted(catalogue: Catalogue, run: RunKey): boolean {
  const started = catalogue.run(run);
  return started.kind === "found" && started.value.kind === "active";
}

async function readyToAsk(
  wiring: Wiring,
  catalogue: Catalogue,
  given: {
    readonly run: string;
    readonly concept: string | undefined;
    readonly archetype: readonly string[] | undefined;
    readonly yes: string | undefined;
    readonly askedBy: string | undefined;
    readonly madeWith: string | undefined;
    readonly sourceType: string | undefined;
  },
): Promise<ReadyToAsk> {
  const { concept, yes } = given;
  if (concept === undefined)
    return {
      ok: false,
      causeCode: "DOMAIN_CONCEPT_UNREADABLE",
      message:
        "No --concept was given, so nothing was asked for. Pass the Concept file that meme make plan read.",
    };
  if (yes === undefined)
    return {
      ok: false,
      causeCode: "DOMAIN_YES_MISMATCH",
      message:
        "No --yes was given, so nothing was asked for. Run meme make plan and use the yes it gives.",
    };
  const found = conceptFrom(given.run, concept, wiring.workingFolder);
  if (!found.ok) return found;
  const studio = adapterFor(wiring.ports.imageStudio, "image Studio");
  if (!studio.ok) return studio;
  const resolved = resolveImageRunStudio(studio.port, {
    madeWith: given.madeWith,
    sourceType: given.sourceType,
  });
  if (!resolved.ok) return resolved;
  const planned = resolveMemePlan(
    memePacksOf(wiring, hasStarted(catalogue, found.run) ? "allow" : "refuse"),
    found.run,
    found.concept,
    given.archetype,
  );
  if (!planned.ok) return planned;
  const answer = resolveAnswerPicture(
    wiring.workingFolder,
    concept,
    found.concept,
    planned.request.references,
  );
  if (!answer.ok) return answer;
  const { answerPicture } = answer;
  const planText = planTextOf(planned.request, resolved.imageStudio, {
    archetypes: planned.composed.settings.archetypes,
    packs: planned.composed.settings.packs,
    items: planned.composed.items,
    joke: found.concept.joke,
    answers: answerPicture === null ? null : storedMemeAnswerOf(answerPicture),
  });
  const requestSha256 = sha256Of(new TextEncoder().encode(planText));
  if (yes !== requestSha256)
    return {
      ok: false,
      causeCode: "DOMAIN_YES_MISMATCH",
      message: `${nothingByCommand(studio.port.capabilities.kind)}: the yes is for a different request. The Concept,${answerPicture === null ? "" : " the original it answers,"} Archetype, Packs, reference images, Run key or picture details are not the ones that were shown.`,
    };
  const next = {
    studio: studio.port,
    imageStudio: resolved.imageStudio,
    composed: planned.composed,
    request: planned.request,
    requestSha256,
    yes: { sha256: yes, planText },
    conceptBytes: found.conceptBytes,
    answerPicture,
  };
  const blocked = await runBlock(catalogue, {
    ...next,
    askedBy: given.askedBy,
  });
  if (blocked !== null)
    return {
      ok: false,
      causeCode: blocked.causeCode,
      message: blocked.message,
    };
  const spending = await preflightDrawSpending({
    wiring,
    catalogue,
    draw: memeDraw(next.studio, next.request),
  });
  return spending.ok
    ? { ok: true, ...next }
    : { ok: false, causeCode: spending.causeCode, message: spending.message };
}

export function memeMake(
  state: ReturnType<typeof stateAddon>,
  wiring: Wiring,
  catalogue: Catalogue,
) {
  return changing({
    identity,
    route: ["meme", "make"],
    summary:
      "Take a handed-in picture or draw one from a Concept, only with the yes that meme make plan gave for this exact request. The picture is a Preview until artifact promote.",
    input: {
      ...emptyInput,
      options: memeMakeFlags,
      constraints: memeMakeConstraints,
    },
    capabilities: { programs: true },
    effectClass: "external",
    effects: makeEffects,
    ifNoResult: state.descriptor.ifNoResult,
    heldLockCause: "DOMAIN_CHANGE_HELD",
    unresolvedCaseCause: "DOMAIN_RUN_UNRESOLVED",
    stations: [
      successStation(identity, "The Preview picture is saved."),
      endChangeStation(identity),
      runUnknownStation(identity),
      conceptStation(identity),
      answerPictureStation(identity),
      archetypeRefusedStation(identity),
      itemRefusedStation(identity),
      jokeRefusedStation(identity),
      packStation(identity),
      memeRunStation(identity),
      handedInFlagsStation(identity),
      requestRefusedStation(identity),
      imageStudioStation(identity),
      runRecordStation(identity),
      runLabelStation(identity),
      handedInImageStation(identity),
      spendingRefusedStation(identity),
      spendingUnreadableStation(identity),
      stateUnreadableStation(identity),
      stepStation(identity),
      ...memeEndingStations(identity),
      partialStation(identity, makeAgain),
      ...coordinationStations(identity, makeAgain),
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
          | "DOMAIN_HAND_IN_INVALID"
          | "DOMAIN_YES_MISMATCH"
          | "DOMAIN_ADAPTER_MISSING"
          | "DOMAIN_RUN_UNKNOWN"
          | "DOMAIN_RUN_USED"
          | "DOMAIN_RUN_LABEL_CHANGED"
          | "DOMAIN_IMAGE_EARLY"
          | "DOMAIN_SPENDING_REFUSED"
          | "DOMAIN_SPENDING_UNREADABLE"
          | "DOMAIN_STATE_UNREADABLE"
          | "DOMAIN_STEP_FAILED"
          | "DOMAIN_CHANGE_HELD"
          | "DOMAIN_RUN_UNRESOLVED"
          | "DOMAIN_STATE_UNAVAILABLE",
        message: string,
      ) =>
        context.result(
          { commandIdentity: identity, causeCode },
          { message, data: null, effects: unchangedEffects },
        );
      if (input["--give-up"] === true) {
        const ended = await endMakeChange(
          {
            state,
            capability: context.state,
            command: identity,
            effects: makeEffects,
          },
          wiring,
          catalogue,
          input["--run"],
        );
        return ended.ok
          ? context.result(
              {
                commandIdentity: identity,
                causeCode:
                  "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
              },
              ended.facts,
            )
          : refuse(ended.causeCode, ended.message);
      }
      const ready = await readyToAsk(wiring, catalogue, {
        run: input["--run"],
        concept: input["--concept"],
        archetype: input["--archetype"],
        yes: input["--yes"],
        askedBy: input["--asked-by"],
        madeWith: input["--made-with"],
        sourceType: input["--source-type"],
      });
      if (!ready.ok) return refuse(ready.causeCode, ready.message);
      const { request, studio } = ready;
      const { run } = request;
      const key = ArtifactKey.forRun(run);
      const nothing = nothingByCommand(studio.capabilities.kind);
      const work = keepEnding<MemeEnding>(causeFrom);
      const outcome = await state.transaction(
        context.state,
        {
          command: identity,
          scope: { resources: [{ resource: "artifact", key: key.text }] },
          facts: { run: run.text, artifact: key.text },
          supersedeUnresolved: true,
        },
        (transaction) =>
          work.run(() =>
            runMeme(transaction, {
              ...ready,
              catalogue,
              clock: wiring.clock,
              askedBy: input["--asked-by"],
              signal: context.signal,
              programs: context.programs,
            }),
          ),
      );
      if (outcome.kind !== "ran") {
        const refused = coordinationCause(outcome);
        return refuse(refused.causeCode, `${nothing}. ${refused.message}`);
      }
      const { proof } = outcome;
      const ending = work.result();
      const facts = { idempotencyKey: run.text };
      const stopped = stoppedText(ending);
      const stored = stateText(outcome, stopped);
      if (proof.transactionState === "unchanged")
        return ending.kind === "refused"
          ? refuse(ending.causeCode, ending.message)
          : refuse("DOMAIN_STEP_FAILED", `${nothing}. ${stopped}${stored}`);
      const unfinished = partialText(
        run,
        studio.capabilities.kind,
        stopped,
        stored,
      );
      if (proof.transactionState === "partially-completed") {
        const partial = partialOutcome(run, ending, unfinished);
        return context.result(
          { commandIdentity: identity, causeCode: partial.causeCode },
          {
            message: partial.message,
            data: null,
            transaction: proof,
            ...facts,
          },
        );
      }
      const spendingNotice = await spendingMessageAfterMake({
        wiring,
        catalogue,
        draw: memeDraw(studio, request),
        pictureSaved: ending.kind === "saved",
      });
      if (proof.transactionState === "unknown") {
        const unknown = unknownOutcome(run, ending, unfinished);
        return context.result(
          { commandIdentity: identity, causeCode: unknown.causeCode },
          {
            message: `${unknown.message}${spendingNotice}`,
            data: null,
            transaction: proof,
            ...facts,
          },
        );
      }
      if (ending.kind !== "saved")
        return context.result(
          {
            commandIdentity: identity,
            causeCode: isWaiting(ending)
              ? "DOMAIN_IMAGE_WAITING"
              : "DOMAIN_IMAGE_NOT_DRAWN",
          },
          {
            message: `${answerText(run, ending) ?? unfinished}${spendingNotice}`,
            data: null,
            transaction: proof,
            ...facts,
          },
        );
      const saved: MemeImageRecord = ending.artifact;
      const parsedTry = parseMemeRun(run);
      return context.result(
        {
          commandIdentity: identity,
          causeCode: "SUCCESS_COMPLETED" satisfies keyof typeof commonCauses,
        },
        {
          message: `${previewMessage(saved, parsedTry.number)}${spendingNotice}`,
          data: {
            run: run.text,
            askedBy: saved.provenance.askedBy,
            ...artifactState(catalogue, saved),
            meme: parsedTry.meme.text,
            number: parsedTry.number,
          },
          transaction: proof,
          ...facts,
        },
      );
    },
  });
}
