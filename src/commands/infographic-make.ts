import { basename } from "node:path";
import { changing, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses, ProgramsCapability } from "agent-cli-kernel";
import type { stateAddon } from "agent-cli-kernel/addons/state";
import { ArtifactKey, RunKey } from "../artifact/rules.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import {
  causeFrom,
  keepEnding,
  messageText,
  stateText,
} from "./change-ending.ts";
import {
  preflightDrawSpending,
  spendingMessageAfterMake,
} from "./draw-spending.ts";
import { infographicEndingText } from "./infographic-ending.ts";
import {
  infographicAskedFrom,
  infographicMakeConstraints,
  infographicMakeFlags,
  infographicStudioFor,
} from "./infographic-flags.ts";
import { planInfographic } from "./infographic-request.ts";
import type { InfographicAsked, RequestCause } from "./infographic-request.ts";
import {
  infographicDraw,
  infographicRunBlock,
  runInfographic,
} from "./infographic-run.ts";
import type { InfographicMade } from "./infographic-run.ts";
import {
  infographicEndingStations,
  infographicRequestStations,
  infographicRunStations,
  infographicStudioStation,
} from "./infographic-stations.ts";
import { infographicYesFor } from "./infographic-yes.ts";
import { namedInfographicStudios } from "../shared/ports.ts";
import { coordinationCause } from "./preflight.ts";
import type { CauseRefused } from "./preflight.ts";
import {
  spendingRefusedStation,
  spendingUnreadableStation,
} from "./spending-stations.ts";
import {
  coordinationStations,
  partialStation,
  sourceStation,
  stateUnreadableStation,
  stepStation,
  successStation,
} from "./stations.ts";
import type { Wiring } from "./wiring.ts";

const identity = "agent-content-studio.infographic-make";
const makeAgain = "the same infographic make command";
const makeEffects = [
  "infographic.ask",
  "infographic.begin",
  "record.preview",
  "spending.reserve",
  "spending.settle",
] as const;

type MakeRefusedCause =
  | RequestCause
  | "DOMAIN_ADAPTER_MISSING"
  | "DOMAIN_CHANGE_HELD"
  | "DOMAIN_RUN_KEY_INVALID"
  | "DOMAIN_RUN_USED"
  | "DOMAIN_SPENDING_REFUSED"
  | "DOMAIN_SPENDING_UNREADABLE"
  | "DOMAIN_STATE_UNREADABLE"
  | "DOMAIN_YES_MISMATCH";

type MakeRefused = {
  readonly causeCode:
    | MakeRefusedCause
    | "DOMAIN_STEP_FAILED"
    | "DOMAIN_RUN_UNRESOLVED"
    | "DOMAIN_STATE_UNAVAILABLE";
  readonly message: string;
};

type InfographicWork = Parameters<typeof runInfographic>[1];
type Refusal = Extract<
  InfographicMade,
  { readonly kind: "refused" }
>["refusal"];

function refusedText(
  catalogue: Catalogue,
  about: { readonly name: string; readonly studio: string | null },
  refusal: Refusal | CauseRefused<MakeRefusedCause>,
): { readonly causeCode: MakeRefusedCause; readonly message: string } {
  if ("preview" in refusal) {
    const { key, stage, provenance } = refusal.preview;
    return {
      causeCode: "DOMAIN_RUN_USED",
      message: infographicEndingText(
        {
          name: provenance.keyMessage,
          studio: provenance.studio,
          picture: catalogue.imagePath(key, stage),
        },
        stage === "final"
          ? { kind: "kept", note: "" }
          : { kind: "preview", artifact: key.text },
      ),
    };
  }
  const { causeCode, message } = refusal;
  return {
    causeCode,
    message: infographicEndingText(
      { ...about, picture: null },
      {
        kind: causeCode === "DOMAIN_CHANGE_HELD" ? "held" : "refused",
        message,
      },
    ),
  };
}

function startedWith(
  catalogue: Catalogue,
  run: RunKey,
  yes: string,
  studio: string,
): {
  readonly run: RunKey;
  readonly isElsewhere: boolean;
  readonly refusal: Refusal | CauseRefused<MakeRefusedCause>;
} | null {
  const found = catalogue.run(run);
  if (
    found.kind !== "found" ||
    found.value.kind !== "infographic" ||
    found.value.requestSha256 !== yes
  )
    return null;
  const asked = found.value.studio;
  const isElsewhere = asked !== studio;
  const artifact = catalogue.artifact(ArtifactKey.forRun(run));
  if (artifact.kind === "found" && artifact.value.kind === "infographic")
    return {
      run,
      isElsewhere,
      refusal: { ok: false, preview: artifact.value },
    };
  const sameStudio = namedInfographicStudios.some((name) => name === asked)
    ? `add --studio ${asked}`
    : "leave out --studio";
  return {
    run,
    isElsewhere,
    refusal: {
      ok: false,
      causeCode: "DOMAIN_YES_MISMATCH",
      message: isElsewhere
        ? `Run ${run.text} already started with this yes in ${asked}, so nothing was sent to ${studio}. Run the same command again, and ${sameStudio}.`
        : `Run ${run.text} already started with this yes, and the note, Outline, key message, Settings or cost is different now. Put back what changed, then run the same command. If you cannot, look in ${studio} for the picture first: a new Plan sends a new request, which may cost again.`,
    },
  };
}

async function readyToMake(
  wiring: Wiring,
  catalogue: Catalogue,
  given: {
    readonly asked: InfographicAsked;
    readonly studio: string | undefined;
    readonly run: string;
    readonly yes: string;
    readonly askedBy: string | undefined;
    readonly signal: AbortSignal;
    readonly programs: ProgramsCapability;
  },
): Promise<
  | { readonly ok: true; readonly work: InfographicWork }
  | {
      readonly ok: false;
      readonly name: string;
      readonly studio: string | null;
      readonly refusal: Refusal | CauseRefused<MakeRefusedCause>;
    }
> {
  const { asked, yes, signal, programs } = given;
  const note = basename(asked.sourcePath);
  const adapter = infographicStudioFor(
    wiring.ports,
    given.studio,
    programs.inspect,
  );
  if (!adapter.ok)
    return { ok: false, name: note, studio: null, refusal: adapter };
  const { port } = adapter;
  const { studio } = port;
  const run = RunKey.parse(given.run);
  const started = run.ok
    ? startedWith(catalogue, run.value, yes, studio)
    : null;
  const planned = planInfographic(port, asked, wiring.workingFolder);
  if (!planned.ok) {
    if (started === null)
      return { ok: false, name: note, studio, refusal: planned };
    if (started.isElsewhere || "preview" in started.refusal)
      return { ok: false, name: note, studio, refusal: started.refusal };
    return {
      ok: false,
      name: note,
      studio,
      refusal: {
        ok: false,
        causeCode: planned.causeCode,
        message: `${messageText(planned.message)}. Run ${started.run.text} already started with this yes: put back what was there and run the same command. If you cannot, look in ${studio} for the picture first: a new Plan sends a new request, which may cost again.`,
      },
    };
  }
  const stop = (refusal: Refusal | CauseRefused<MakeRefusedCause>) =>
    ({ ok: false, name: planned.keyMessage, studio, refusal }) as const;
  if (!run.ok)
    return stop({
      ok: false,
      causeCode: "DOMAIN_RUN_KEY_INVALID",
      message: `${run.cause}. Use the Run key that infographic make plan gave.`,
    });
  const { settings } = asked;
  const requestSha256 = infographicYesFor(run.value, studio, settings, planned);
  if (yes !== requestSha256)
    return stop(
      started?.refusal ?? {
        ok: false,
        causeCode: "DOMAIN_YES_MISMATCH",
        message:
          "The yes is for a different request: the Run, Studio, cost, Settings, key message, note or Outline is not the one that was shown. Run infographic make plan and use the command it gives.",
      },
    );
  const work: InfographicWork = {
    port,
    catalogue,
    clock: wiring.clock,
    run: run.value,
    planned,
    settings,
    requestSha256,
    askedBy: given.askedBy ?? "me",
    hasStarted: catalogue.run(run.value).kind !== "missing",
    signal,
    programs,
  };
  const blocked = await infographicRunBlock(work);
  if (blocked !== null) return stop(blocked);
  const spending = await preflightDrawSpending({
    wiring,
    catalogue,
    draw: infographicDraw(work),
  });
  return spending.ok ? { ok: true, work } : stop(spending);
}

function unsavedText(work: InfographicWork, made: InfographicMade): string {
  const about = {
    name: work.planned.keyMessage,
    picture: null,
    studio: work.port.studio,
  };
  return infographicEndingText(
    about,
    made.kind === "answered"
      ? made.answer
      : {
          kind: "stopped",
          reason:
            made.kind === "threw"
              ? made.reason
              : made.kind === "refused" && "message" in made.refusal
                ? made.refusal.message
                : "a step was not confirmed",
        },
  );
}

export function infographicMake(
  state: ReturnType<typeof stateAddon>,
  wiring: Wiring,
  catalogue: Catalogue,
) {
  return changing({
    identity,
    route: ["infographic", "make"],
    summary:
      "Ask the infographic Studio for one picture of one note, only with the yes that infographic make plan gave for this exact request. The request is never sent twice. The picture is saved as a Preview.",
    input: {
      ...emptyInput,
      options: infographicMakeFlags,
      constraints: infographicMakeConstraints,
    },
    capabilities: { programs: true },
    effectClass: "external",
    effects: makeEffects,
    ifNoResult: state.descriptor.ifNoResult,
    heldLockCause: "DOMAIN_CHANGE_HELD",
    unresolvedCaseCause: "DOMAIN_RUN_UNRESOLVED",
    stations: [
      successStation(identity, "The Preview picture is saved."),
      infographicStudioStation(identity),
      sourceStation(identity),
      ...infographicRequestStations(identity),
      ...infographicRunStations(identity),
      spendingRefusedStation(identity),
      spendingUnreadableStation(identity),
      stateUnreadableStation(identity),
      stepStation(identity),
      ...infographicEndingStations(identity),
      partialStation(identity, makeAgain),
      ...coordinationStations(identity, makeAgain),
    ],
    run: async (input, context) => {
      const refuse = ({ causeCode, message }: MakeRefused) =>
        context.result(
          { commandIdentity: identity, causeCode },
          { message, data: null, effects: unchangedEffects },
        );
      const ready = await readyToMake(wiring, catalogue, {
        asked: infographicAskedFrom(input),
        studio: input["--studio"],
        run: input["--run"],
        yes: input["--yes"],
        askedBy: input["--asked-by"],
        signal: context.signal,
        programs: context.programs,
      });
      if (!ready.ok)
        return refuse(refusedText(catalogue, ready, ready.refusal));
      const { work } = ready;
      const { run, planned, port } = work;
      const about = { name: planned.keyMessage, studio: port.studio };
      const facts = { run: run.text, artifact: ArtifactKey.forRun(run).text };
      const kept = keepEnding<InfographicMade>(causeFrom);
      const outcome = await state.transaction(
        context.state,
        {
          command: identity,
          scope: {
            resources: [{ resource: "artifact", key: facts.artifact }],
          },
          facts,
          supersedeUnresolved: true,
        },
        (transaction) => kept.run(() => runInfographic(transaction, work)),
      );
      if (outcome.kind !== "ran") {
        const { causeCode, message } = coordinationCause(outcome);
        return refuse({
          causeCode,
          message: infographicEndingText(
            { ...about, picture: null },
            { kind: "held", message },
          ),
        });
      }
      const { proof } = outcome;
      const made = kept.result();
      if (proof.transactionState === "unchanged")
        return refuse(
          made.kind === "refused"
            ? refusedText(catalogue, about, made.refusal)
            : {
                causeCode: "DOMAIN_STEP_FAILED",
                message: unsavedText(work, made),
              },
        );
      const spending = await spendingMessageAfterMake({
        wiring,
        catalogue,
        draw: infographicDraw(work),
        pictureSaved: made.kind === "saved",
      });
      if (made.kind === "saved" && proof.transactionState === "completed") {
        const { artifact, copyProblem } = made;
        const copyText =
          copyProblem === null
            ? ""
            : ` The Preview is saved, but its first copy beside the sent record was not (${copyProblem}).`;
        const picture = catalogue.imagePath(artifact.key, artifact.stage);
        return context.result(
          {
            commandIdentity: identity,
            causeCode: "SUCCESS_COMPLETED" satisfies keyof typeof commonCauses,
          },
          {
            message: `${infographicEndingText({ ...about, picture }, { kind: "preview", artifact: facts.artifact })}${copyText}${spending}`,
            data: {
              ...facts,
              stage: artifact.stage,
              image: picture,
              provenance: artifact.provenance,
            },
            transaction: proof,
            idempotencyKey: run.text,
          },
        );
      }
      const message = `${unsavedText(work, made)}${stateText(outcome, "")}${spending}`;
      const ended = { message, data: null, idempotencyKey: run.text };
      const answered = made.kind === "answered" ? made.answer.kind : null;
      switch (proof.transactionState) {
        case "completed":
          return context.result(
            { commandIdentity: identity, causeCode: "DOMAIN_IMAGE_NOT_DRAWN" },
            { ...ended, transaction: proof },
          );
        case "partially-completed":
          return context.result(
            {
              commandIdentity: identity,
              causeCode:
                answered === "drawing"
                  ? "DOMAIN_IMAGE_DRAWING"
                  : "DOMAIN_CHANGE_PARTIAL",
            },
            { ...ended, transaction: proof },
          );
        case "unknown":
          return context.result(
            {
              commandIdentity: identity,
              causeCode:
                answered === "in-doubt"
                  ? "DOMAIN_IMAGE_IN_DOUBT"
                  : "DOMAIN_CHANGE_UNCONFIRMED",
            },
            { ...ended, transaction: proof },
          );
        default: {
          const unhandled: never = proof;
          return unhandled;
        }
      }
    },
  });
}
