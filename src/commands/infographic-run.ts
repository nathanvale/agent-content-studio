import type { ProgramsCapability, RecordedEffect } from "agent-cli-kernel";
import { ArtifactKey, requestKeyFor } from "../artifact/rules.ts";
import type { RunKey } from "../artifact/rules.ts";
import type { InfographicArtifact } from "../catalogue/artifact-record.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import type { InfographicRunRecord } from "../catalogue/infographic-run.ts";
import { sentStateOf } from "../catalogue/sent-record.ts";
import type { InfographicSettings } from "../infographic/rules.ts";
import { sha256Of } from "../keep/rules.ts";
import type {
  InfographicAnswer,
  InfographicStudioPort,
} from "../shared/ports.ts";
import { centsToCost } from "../spending/cost.ts";
import type { SpendingClock } from "../spending/rules.ts";
import { causeFrom, completedFrom } from "./change-ending.ts";
import type { EndingCause, NotRun } from "./change-ending.ts";
import { reserveDrawSpending, settleDrawSpending } from "./draw-spending.ts";
import type { SpendingDraw } from "./draw-spending.ts";
import { askStudio, isNotSent, lookAtRun } from "./infographic-ask.ts";
import type { InfographicPlanned } from "./infographic-request.ts";
import { infographicPlanTextFor } from "./infographic-yes.ts";
import type { CauseRefused } from "./preflight.ts";
import type { SpendingRefusal } from "./spending-look.ts";

type InfographicEffect =
  | "infographic.begin"
  | "spending.reserve"
  | "infographic.ask"
  | "spending.settle"
  | "record.preview";

type InfographicChange = {
  record<T>(
    effect: InfographicEffect,
    operation: (effect?: RecordedEffect<InfographicEffect>) => Promise<T>,
    readBack: (result: T) => Promise<boolean>,
  ): Promise<T>;
  notNeeded(input: {
    readonly effect: Exclude<InfographicEffect, "infographic.begin">;
    readonly reason: string;
  }): Promise<void>;
};

type InfographicWork = {
  readonly port: InfographicStudioPort;
  readonly catalogue: Catalogue;
  readonly clock: SpendingClock;
  readonly run: RunKey;
  readonly planned: InfographicPlanned;
  readonly settings: InfographicSettings;
  readonly requestSha256: string;
  readonly askedBy: string;
  readonly hasStarted: boolean;
  readonly signal: AbortSignal;
  readonly programs?: Pick<ProgramsCapability, "domain">;
};

type RunBlocked =
  | CauseRefused<"DOMAIN_RUN_USED" | "DOMAIN_STATE_UNREADABLE">
  | { readonly ok: false; readonly preview: InfographicArtifact };

export type InfographicMade =
  | NotRun
  | EndingCause
  | { readonly kind: "refused"; readonly refusal: RunBlocked | SpendingRefusal }
  | {
      readonly kind: "answered";
      readonly answer: Exclude<InfographicAnswer, { readonly kind: "done" }>;
    }
  | {
      readonly kind: "saved";
      readonly artifact: InfographicArtifact;
      readonly copyProblem: string | null;
    };

function used(message: string): RunBlocked {
  return { ok: false, causeCode: "DOMAIN_RUN_USED", message };
}

function unreadable(reason: string): RunBlocked {
  return { ok: false, causeCode: "DOMAIN_STATE_UNREADABLE", message: reason };
}

function askFor(work: InfographicWork) {
  const { catalogue, run, requestSha256, port, planned, hasStarted } = work;
  return {
    catalogue,
    run,
    requestSha256,
    studio: port.studio,
    isPaid: planned.studioPlan.usCents !== null,
    hasStarted,
    look: (asked: RunKey) => port.look(asked),
  };
}

export function infographicDraw(work: InfographicWork): SpendingDraw {
  const { usCents } = work.planned.studioPlan;
  return {
    run: work.run,
    cost: usCents === null ? null : centsToCost(usCents),
    look: async () => {
      const look = await lookAtRun(askFor(work));
      return look.kind === "unreadable"
        ? {
            kind: "in-doubt",
            causeCode: "sent-record-unreadable",
            message: look.reason,
            sent: "unknown",
            paid: "unknown",
          }
        : look;
    },
    studios: [
      { name: work.port.studio, look: (asked) => work.port.look(asked) },
    ],
  };
}

export async function infographicRunBlock(
  work: InfographicWork,
): Promise<RunBlocked | null> {
  const { catalogue, run, requestSha256, askedBy } = work;
  const newRun = "Run infographic make plan to start a new Run.";
  const found = catalogue.run(run);
  if (found.kind === "unreadable") return unreadable(found.reason);
  const artifact = catalogue.artifact(ArtifactKey.forRun(run));
  if (artifact.kind === "unreadable") return unreadable(artifact.reason);
  if (found.kind === "missing") {
    if (catalogue.job(requestKeyFor(run.text, "preview")).kind !== "missing")
      return used(`Run ${run.text} belongs to other work. ${newRun}`);
  } else if (
    found.value.kind !== "infographic" ||
    found.value.requestSha256 !== requestSha256
  )
    return used(`Run ${run.text} was started for something else. ${newRun}`);
  else if (found.value.askedBy !== askedBy)
    return used(
      `Run ${run.text} was asked for by ${found.value.askedBy}, not ${askedBy}. Pass --asked-by ${found.value.askedBy}.`,
    );
  if (artifact.kind === "found")
    return artifact.value.kind === "infographic"
      ? { ok: false, preview: artifact.value }
      : used(`Run ${run.text} belongs to other work. ${newRun}`);
  const sent = await sentStateOf(catalogue, run);
  return sent.kind === "unreadable"
    ? unreadable(
        `${sent.reason}. Nothing says whether this request was sent, so it is not sent again. Restore that file, or look in ${work.port.studio} for the picture before you run infographic make plan for a new Run. A new Plan may cost again.`,
      )
    : null;
}

function runRecordOf(work: InfographicWork): InfographicRunRecord {
  const { run, requestSha256, askedBy, port, planned } = work;
  const { name, sha256 } = planned.source;
  return {
    kind: "infographic",
    run,
    requestSha256,
    askedBy,
    studio: port.studio,
    keyMessage: planned.keyMessage,
    source: { name, path: planned.sourcePath, sha256 },
  };
}

async function beginRun(
  transaction: InfographicChange,
  work: InfographicWork,
): Promise<boolean> {
  const { catalogue, run, requestSha256 } = work;
  const begun = await completedFrom(
    (readBack) =>
      transaction.record(
        "infographic.begin",
        () => catalogue.createRun(runRecordOf(work)),
        readBack,
      ),
    () => {
      const back = catalogue.run(run);
      return Promise.resolve(
        back.kind === "found" &&
          back.value.kind === "infographic" &&
          back.value.requestSha256 === requestSha256,
      );
    },
  );
  return begun.kind === "confirmed";
}

type Asked = Awaited<ReturnType<typeof askStudio>>;

async function answerStands(
  work: InfographicWork,
  answer: Asked,
): Promise<boolean> {
  if (answer.kind === "in-doubt" || answer.kind === "unreadable") return false;
  if (answer.kind === "done") return true;
  const look = await lookAtRun(askFor(work));
  if (isNotSent(answer)) return look.kind === "not-sent";
  return look.kind === answer.kind;
}

async function savePreview(
  transaction: InfographicChange,
  work: InfographicWork,
  answer: Extract<InfographicAnswer, { readonly kind: "done" }>,
): Promise<InfographicArtifact> {
  const { catalogue, run, planned, settings, port, requestSha256, askedBy } =
    work;
  const { source, keyMessage, focus, outline } = planned;
  const key = ArtifactKey.forRun(run);
  const artifact: InfographicArtifact = {
    key,
    kind: "infographic",
    stage: "preview",
    imageSha256: sha256Of(answer.image),
    provenance: {
      studio: port.studio,
      madeBy: port.madeBy,
      madeAt: new Date(work.clock.now()).toISOString(),
      requestSha256,
      askedBy,
      keyMessage,
      sourceName: source.name,
      sourceSha256: source.sha256,
      settings: { ...settings, focus },
      outline,
      cost: answer.usage,
    },
    kept: null,
  };
  const paths = {
    image: catalogue.imagePath(key, "preview"),
    source: catalogue.sourcePath(key),
  };
  await transaction.record(
    "record.preview",
    async () => {
      await catalogue.writeBytes(paths.source, source.bytes);
      await catalogue.writeBytes(paths.image, answer.image);
      await catalogue.writeArtifact(artifact);
    },
    () => {
      const isSaved = (path: string, sha256: string) => {
        const back = catalogue.readBytes(path);
        return back.kind === "read" && sha256Of(back.bytes) === sha256;
      };
      return Promise.resolve(
        catalogue.artifact(key).kind === "found" &&
          isSaved(paths.image, artifact.imageSha256) &&
          isSaved(paths.source, source.sha256),
      );
    },
  );
  return artifact;
}

export async function runInfographic(
  transaction: InfographicChange,
  given: InfographicWork,
): Promise<InfographicMade> {
  const work = {
    ...given,
    hasStarted: given.catalogue.run(given.run).kind !== "missing",
  };
  const { catalogue, clock, run, planned, signal, port, settings } = work;
  const yes = {
    sha256: work.requestSha256,
    planText: infographicPlanTextFor(run, port.studio, settings, planned),
  };
  const blocked = await infographicRunBlock(work);
  if (blocked !== null) return { kind: "refused", refusal: blocked };
  if (!(await beginRun(transaction, work)))
    return {
      kind: "threw",
      reason: `the record of Run ${run.text} could not be read back`,
    };
  const draw = infographicDraw(work);
  const spending = { transaction, catalogue, clock, draw, signal };
  const reserved = await reserveDrawSpending(spending);
  if (!reserved.ok) return { kind: "refused", refusal: reserved };
  const seen = { stands: false };
  const answer = await transaction.record<Asked>(
    "infographic.ask",
    (effect) =>
      askStudio({
        ...askFor(work),
        draw: () =>
          planned.draw(
            run,
            yes,
            signal,
            effect === undefined
              ? undefined
              : work.programs?.domain(effect).start,
          ),
      }),
    async (given) => {
      seen.stands = await answerStands(work, given);
      return seen.stands;
    },
  );
  if (answer.kind === "unreadable")
    return { kind: "threw", reason: answer.reason };
  await settleDrawSpending({
    ...spending,
    answer,
    isFresh: reserved.isFresh,
  });
  if (answer.kind === "done")
    return {
      kind: "saved",
      artifact: await savePreview(transaction, work, answer).catch(
        (error: unknown) => {
          if (answer.copyProblem === undefined) throw error;
          throw new Error(
            `the picture arrived from ${work.port.studio}, and neither copy of it could be saved: ${causeFrom(error).reason}`,
            { cause: error },
          );
        },
      ),
      copyProblem: answer.copyProblem ?? null,
    };
  if (seen.stands && answer.kind !== "drawing")
    await transaction.notNeeded({
      effect: "record.preview",
      reason: "The infographic Studio gave no picture to save.",
    });
  return { kind: "answered", answer };
}
