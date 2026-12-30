import { changing, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import type { stateAddon } from "agent-cli-kernel/addons/state";
import { ArtifactKey } from "../artifact/rules.ts";
import type { RunKey } from "../artifact/rules.ts";
import { parseMemeRun } from "../artifact/run-numbers.ts";
import type { MemeImageRecord } from "../catalogue/artifact-record.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import { planTextOf } from "../concept/rules.ts";
import { storedMemeAnswerOf } from "../handed-in/answer-picture.ts";
import { sha256Of } from "../keep/rules.ts";
import {
  messageText,
  keepEnding,
  causeFrom,
  stateText,
} from "./change-ending.ts";
import { resolveAnswerPicture, resolveMemePlan } from "./meme-archetype.ts";
import {
  conceptFrom,
  memeMakeFlags,
  resolveImageRunStudio,
} from "./meme-flags.ts";
import { runMeme, runBlock } from "./meme-run.ts";
import type { MemeEnding } from "./meme-run.ts";
import {
  preflightDrawSpending,
  spendingMessageAfterMake,
} from "./meme-spending.ts";
import { artifactState, stateWords } from "./meme-state.ts";
import {
  spendingRefusedStation,
  spendingUnreadableStation,
} from "./spending-stations.ts";
import {
  answerPictureStation,
  archetypeRefusedStation,
  conceptStation,
  handedInFlagsStation,
  handedInImageStation,
  imageStudioStation,
  itemRefusedStation,
  jokeRefusedStation,
  memeRunStation,
  memeEndingStations,
  runLabelStation,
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
const rerun = "the same meme make command";

function stoppedText(ending: MemeEnding): string {
  if (ending.kind === "refused")
    return `${ending.message} No picture was asked for.`;
  if (ending.kind === "threw") return `The change stopped: ${ending.reason}.`;
  if (ending.kind === "answered" && ending.answer.kind === "refused")
    return `${messageText(ending.answer.cause)}. ${messageText(ending.answer.repair)}.`;
  return "A step was not confirmed.";
}

function nothingByCommand(kind: "draw" | "hand-in"): string {
  return kind === "hand-in"
    ? "This command saved nothing"
    : "This command sent nothing to an image Studio and spent nothing";
}

function answerText(
  run: RunKey,
  ending: MemeEnding,
  only?: "drawing" | "waiting" | "in-doubt",
): string | null {
  if (ending.kind !== "answered") return null;
  const { answer } = ending;
  return only === undefined || answer.kind === only
    ? stateWords(run, answer).message
    : null;
}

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

async function readyToAsk(
  wiring: Wiring,
  catalogue: Catalogue,
  given: {
    readonly run: string;
    readonly concept: string;
    readonly archetype: readonly string[] | undefined;
    readonly yes: string;
    readonly askedBy: string | undefined;
    readonly madeWith: string | undefined;
    readonly sourceType: string | undefined;
  },
): Promise<ReadyToAsk> {
  const found = conceptFrom(given.run, given.concept, wiring.workingFolder);
  if (!found.ok) return found;
  const studio = adapterFor(wiring.ports.imageStudio, "image Studio");
  if (!studio.ok) return studio;
  const resolved = resolveImageRunStudio(studio.port, {
    madeWith: given.madeWith,
    sourceType: given.sourceType,
  });
  if (!resolved.ok) return resolved;
  const planned = resolveMemePlan(
    wiring,
    found.run,
    found.concept,
    given.archetype,
  );
  if (!planned.ok) return planned;
  const answer = resolveAnswerPicture(
    wiring.workingFolder,
    given.concept,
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
  if (given.yes !== requestSha256)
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
    yes: { sha256: given.yes, planText },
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
    studio: next.studio,
    request: next.request,
  });
  return spending.ok
    ? { ok: true, ...next }
    : { ok: false, causeCode: spending.causeCode, message: spending.message };
}

function previewMessage(saved: MemeImageRecord, number: number): string {
  const key = saved.key.text;
  const tryTag = number >= 2 ? ` (try ${String(number)})` : "";
  if (saved.provenance.kind !== "drawn")
    return `Preview ${key}${tryTag} is ready from the handed-in picture. Look at the picture, then run artifact promote plan ${key} to approve it.`;
  const about = saved.provenance.costFrom === "estimate" ? "about " : "";
  return `Preview ${key}${tryTag} is ready. It cost ${about}${String(saved.provenance.costUsCents)} US cents. Look at the picture, then run artifact promote plan ${key} to approve it.`;
}

function unfinishedText(
  run: RunKey,
  studioKind: "draw" | "hand-in",
  stopped: string,
  stored: string,
): string {
  return studioKind === "hand-in"
    ? `Run ${run.text} is not finished. ${stopped}${stored} Run meme look ${run.text} to see its state, then ${rerun} again.`
    : `Run ${run.text} is not finished. ${stopped}${stored} Run meme look ${run.text} to see its state, then ${rerun} again; the request is not sent twice.`;
}

function partialOutcome(
  run: RunKey,
  ending: MemeEnding,
  unfinished: string,
): {
  readonly causeCode:
    | "DOMAIN_IMAGE_WAITING"
    | "DOMAIN_IMAGE_DRAWING"
    | "DOMAIN_CHANGE_PARTIAL";
  readonly message: string;
} {
  const waiting = answerText(run, ending, "waiting");
  if (waiting !== null)
    return { causeCode: "DOMAIN_IMAGE_WAITING", message: waiting };
  const drawing = answerText(run, ending, "drawing");
  return drawing === null
    ? { causeCode: "DOMAIN_CHANGE_PARTIAL", message: unfinished }
    : { causeCode: "DOMAIN_IMAGE_DRAWING", message: drawing };
}

function unknownOutcome(
  run: RunKey,
  ending: MemeEnding,
  unfinished: string,
): {
  readonly causeCode: "DOMAIN_IMAGE_IN_DOUBT" | "DOMAIN_CHANGE_UNCONFIRMED";
  readonly message: string;
} {
  const inDoubt = answerText(run, ending, "in-doubt");
  return inDoubt === null
    ? { causeCode: "DOMAIN_CHANGE_UNCONFIRMED", message: unfinished }
    : { causeCode: "DOMAIN_IMAGE_IN_DOUBT", message: inDoubt };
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
    },
    capabilities: {},
    effectClass: "external",
    effects: [
      "image.ask",
      "meme.begin",
      "record.preview",
      "spending.reserve",
      "spending.settle",
    ],
    ifNoResult: state.descriptor.ifNoResult,
    heldLockCause: "DOMAIN_CHANGE_HELD",
    unresolvedCaseCause: "DOMAIN_RUN_UNRESOLVED",
    stations: [
      successStation(identity, "The Preview picture is saved."),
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
      partialStation(identity, rerun),
      ...coordinationStations(identity, rerun),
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
      const unfinished = unfinishedText(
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
        studio,
        run,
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
          { commandIdentity: identity, causeCode: "DOMAIN_IMAGE_NOT_DRAWN" },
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
