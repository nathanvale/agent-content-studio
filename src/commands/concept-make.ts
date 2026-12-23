import { changing, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import type { stateAddon } from "agent-cli-kernel/addons/state";
import { ArtifactKey } from "../artifact/rules.ts";
import type { RunKey } from "../artifact/rules.ts";
import type { ConceptRecord } from "../catalogue/artifact-record.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import { keepEnding, causeFrom, stateText } from "./change-ending.ts";
import { conceptMakeFlags, requestFrom } from "./concept-flags.ts";
import { runConcept, runBlock } from "./concept-run.ts";
import type { ConceptEnding } from "./concept-run.ts";
import { artifactState, stateWords } from "./concept-state.ts";
import {
  conceptStation,
  conceptStudioStation,
  conceptEndingStations,
  runLabelStation,
  runRecordStation,
  requestRefusedStation,
} from "./concept-stations.ts";
import { adapterFor, coordinationCause } from "./preflight.ts";
import type { CauseRefused } from "./preflight.ts";
import {
  coordinationStations,
  partialStation,
  runKeyStation,
  stateUnreadableStation,
  stepStation,
  successStation,
} from "./stations.ts";
import type { Wiring } from "./wiring.ts";

const identity = "agent-content-studio.meme-make";
const rerun = "the same meme make command";

function stoppedText(ending: ConceptEnding): string {
  return ending.kind === "threw"
    ? `The change stopped: ${ending.reason}.`
    : "A step was not confirmed.";
}

function nothingFor(run: string): string {
  return `Nothing was sent or spent for Run ${run}`;
}

function answerText(
  run: RunKey,
  ending: ConceptEnding,
  only?: "drawing" | "in-doubt",
): string | null {
  if (ending.kind !== "answered") return null;
  const { answer } = ending;
  return only === undefined || answer.kind === only
    ? stateWords(run, answer).message
    : null;
}

type ReadyToAsk =
  | (Pick<
      Parameters<typeof runConcept>[1],
      "studio" | "request" | "requestSha256" | "conceptBytes"
    > & { readonly ok: true })
  | CauseRefused<
      | "DOMAIN_CONCEPT_UNREADABLE"
      | "DOMAIN_RUN_KEY_INVALID"
      | "DOMAIN_YES_MISMATCH"
      | "DOMAIN_ADAPTER_MISSING"
      | "DOMAIN_RUN_USED"
      | "DOMAIN_RUN_LABEL_CHANGED"
      | "DOMAIN_STATE_UNREADABLE"
    >;

function readyToAsk(
  wiring: Wiring,
  catalogue: Catalogue,
  given: {
    readonly run: string;
    readonly concept: string;
    readonly yes: string;
    readonly askedBy: string | undefined;
  },
): ReadyToAsk {
  const found = requestFrom(given.run, given.concept, wiring.workingFolder);
  if (!found.ok) return found;
  const { request, requestSha256 } = found;
  if (given.yes !== requestSha256)
    return {
      ok: false,
      causeCode: "DOMAIN_YES_MISMATCH",
      message: `${nothingFor(request.run.text)}: the yes is for a different request. The Concept or the Run key is not the one that was shown.`,
    };
  const studio = adapterFor(wiring.ports.conceptStudio, "image Studio");
  if (!studio.ok) return studio;
  const blocked = runBlock(catalogue, {
    ...found,
    askedBy: given.askedBy,
  });
  return blocked === null
    ? { ...found, studio: studio.port }
    : { ok: false, causeCode: blocked.causeCode, message: blocked.message };
}

export function conceptMake(
  state: ReturnType<typeof stateAddon>,
  wiring: Wiring,
  catalogue: Catalogue,
) {
  return changing({
    identity,
    route: ["meme", "make"],
    summary:
      "Draw one picture from a Concept, only with the yes that meme make plan gave for this exact request. The picture is a Preview until artifact promote.",
    input: {
      ...emptyInput,
      options: conceptMakeFlags,
    },
    capabilities: {},
    effectClass: "external",
    effects: ["meme.begin", "picture.ask", "record.preview"],
    ifNoResult: state.descriptor.ifNoResult,
    heldLockCause: "DOMAIN_CHANGE_HELD",
    unresolvedCaseCause: "DOMAIN_RUN_UNRESOLVED",
    stations: [
      successStation(identity, "The picture is drawn and its Preview saved."),
      conceptStation(identity),
      runKeyStation(identity),
      requestRefusedStation(identity),
      conceptStudioStation(identity),
      runRecordStation(identity),
      runLabelStation(identity),
      stateUnreadableStation(identity),
      stepStation(identity),
      ...conceptEndingStations(identity),
      partialStation(identity, rerun),
      ...coordinationStations(identity, rerun),
    ],
    run: async (input, context) => {
      const refuse = (
        causeCode:
          | "DOMAIN_CONCEPT_UNREADABLE"
          | "DOMAIN_RUN_KEY_INVALID"
          | "DOMAIN_YES_MISMATCH"
          | "DOMAIN_ADAPTER_MISSING"
          | "DOMAIN_RUN_USED"
          | "DOMAIN_RUN_LABEL_CHANGED"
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
      const ready = readyToAsk(wiring, catalogue, {
        run: input["--run"],
        concept: input["--concept"],
        yes: input["--yes"],
        askedBy: input["--asked-by"],
      });
      if (!ready.ok) return refuse(ready.causeCode, ready.message);
      const { request } = ready;
      const { run } = request;
      const key = ArtifactKey.forRun(run);
      const work = keepEnding<ConceptEnding>(causeFrom);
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
            runConcept(transaction, {
              ...ready,
              catalogue,
              askedBy: input["--asked-by"],
              signal: context.signal,
            }),
          ),
      );
      if (outcome.kind !== "ran") {
        const refused = coordinationCause(outcome);
        return refuse(
          refused.causeCode,
          `${nothingFor(run.text)}. ${refused.message}`,
        );
      }
      const { proof } = outcome;
      const ending = work.result();
      const facts = { idempotencyKey: run.text };
      const stopped = stoppedText(ending);
      const stored = stateText(outcome, stopped);
      if (proof.transactionState === "unchanged")
        return ending.kind === "refused"
          ? refuse(ending.causeCode, ending.message)
          : refuse(
              "DOMAIN_STEP_FAILED",
              `${nothingFor(run.text)}. ${stopped}${stored}`,
            );
      const unfinished = `Run ${run.text} is not finished. ${stopped}${stored} Run meme look ${run.text} to see its state, then ${rerun} again; the request is not sent twice.`;
      const drawing = answerText(run, ending, "drawing");
      if (proof.transactionState === "partially-completed")
        return context.result(
          {
            commandIdentity: identity,
            causeCode:
              drawing === null
                ? "DOMAIN_CHANGE_PARTIAL"
                : "DOMAIN_PICTURE_DRAWING",
          },
          {
            message: drawing ?? unfinished,
            data: null,
            transaction: proof,
            ...facts,
          },
        );
      const inDoubt = answerText(run, ending, "in-doubt");
      if (proof.transactionState === "unknown")
        return context.result(
          {
            commandIdentity: identity,
            causeCode:
              inDoubt === null
                ? "DOMAIN_CHANGE_UNCONFIRMED"
                : "DOMAIN_PICTURE_IN_DOUBT",
          },
          {
            message: inDoubt ?? unfinished,
            data: null,
            transaction: proof,
            ...facts,
          },
        );
      if (ending.kind !== "saved")
        return context.result(
          { commandIdentity: identity, causeCode: "DOMAIN_PICTURE_NOT_DRAWN" },
          {
            message: answerText(run, ending) ?? unfinished,
            data: null,
            transaction: proof,
            ...facts,
          },
        );
      const saved: ConceptRecord = ending.artifact;
      return context.result(
        {
          commandIdentity: identity,
          causeCode: "SUCCESS_COMPLETED" satisfies keyof typeof commonCauses,
        },
        {
          message: `Preview ${key.text} is ready. It cost ${String(saved.provenance.costUsCents)} US cents. Look at the picture, then run artifact promote ${key.text} to approve it.`,
          data: {
            run: run.text,
            askedBy: saved.provenance.askedBy,
            ...artifactState(catalogue, saved),
          },
          transaction: proof,
          ...facts,
        },
      );
    },
  });
}
