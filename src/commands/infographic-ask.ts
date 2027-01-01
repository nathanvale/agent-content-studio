import type { RunKey } from "../artifact/rules.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import {
  createSentPicture,
  sentPictureOf,
  sentPicturePath,
} from "../catalogue/sent-picture.ts";
import {
  createSentRecord,
  notSentCauseOf,
  recordNotSent,
  sentStateOf,
} from "../catalogue/sent-record.ts";
import type {
  ImageUsage,
  InfographicAnswer,
  InfographicLook,
} from "../shared/ports.ts";
import { parsePictureBytes } from "../shared/picture-bytes.ts";
import { causeFrom, messageText } from "./change-ending.ts";

type InfographicAsk = {
  readonly catalogue: Catalogue;
  readonly run: RunKey;
  readonly requestSha256: string;
  readonly studio: string;
  readonly isPaid: boolean;
  readonly hasStarted: boolean;
  readonly look: (run: RunKey) => Promise<InfographicLook>;
  readonly draw: () => Promise<InfographicAnswer>;
};

type Asked =
  | (InfographicAnswer & { readonly copyProblem?: string })
  | { readonly kind: "unreadable"; readonly reason: string };

type Unreadable = { readonly kind: "unreadable"; readonly reason: string };

function inDoubt(
  message: string,
  isPaid: boolean,
): Extract<InfographicLook, { readonly kind: "in-doubt" }> {
  return {
    kind: "in-doubt",
    causeCode: "no-answer",
    message,
    sent: true,
    paid: isPaid ? "unknown" : "no",
  };
}

async function answerOr<T>(
  asked: () => Promise<T>,
  about: string,
  isPaid: boolean,
): Promise<T | ReturnType<typeof inDoubt>> {
  try {
    return await asked();
  } catch (error) {
    return inDoubt(`${about}: ${causeFrom(error).reason}`, isPaid);
  }
}

function paidFor(
  usage: ImageUsage | null,
  isPaid: boolean,
): "yes" | "no" | "unknown" {
  if (usage !== null) return "yes";
  return isPaid ? "unknown" : "no";
}

type Failed = Extract<InfographicAnswer, { readonly kind: "failed" }>;
type Done = Extract<InfographicAnswer, { readonly kind: "done" }>;
type NotDrawn = Omit<InfographicAsk, "draw">;
type Sent = Exclude<InfographicLook, { readonly kind: "not-sent" }>;

function unusable(
  { catalogue, run, isPaid }: NotDrawn,
  number: number,
  cause: string,
  usage: ImageUsage | null,
): Failed {
  const path = sentPicturePath(catalogue.root, { run, number }, "unusable");
  return {
    kind: "failed",
    causeCode: "broken-picture",
    message: `The Studio gave a file this tool cannot use (${cause}). That file is kept at ${path}`,
    sent: true,
    paid: paidFor(usage, isPaid),
    usage,
  };
}

async function received(
  ask: NotDrawn,
  number: number,
  answer: Done,
): Promise<(Done & { readonly copyProblem?: string }) | Failed> {
  const picture = parsePictureBytes(answer.image);
  const name = picture.ok ? "picture" : "unusable";
  const problem = await createSentPicture(
    ask.catalogue.root,
    { run: ask.run, number },
    name,
    answer,
  ).then(
    () => null,
    (error: unknown) => causeFrom(error).reason,
  );
  if (picture.ok)
    return problem === null ? answer : { ...answer, copyProblem: problem };
  const failed = unusable(ask, number, picture.cause, answer.usage);
  return problem === null
    ? failed
    : {
        ...failed,
        message: `The Studio gave a file this tool cannot use (${picture.cause}), and it could not be kept (${problem})`,
      };
}

function unlisted(
  ask: NotDrawn,
  number: number,
  copyProblem: string,
): ReturnType<typeof inDoubt> | Failed {
  const kept = sentPictureOf(
    ask.catalogue.root,
    { run: ask.run, number },
    "unusable",
  );
  if (kept.kind === "read") {
    const picture = parsePictureBytes(kept.image);
    return unusable(
      ask,
      number,
      picture.ok ? "it was refused when it arrived" : picture.cause,
      kept.usage,
    );
  }
  return inDoubt(
    `the request was sent to ${ask.studio}, which does not list it. It may list it late${copyProblem}`,
    ask.isPaid,
  );
}

async function lookAtSent(ask: NotDrawn, number: number): Promise<Sent> {
  const { catalogue, run, studio } = ask;
  const held = sentPictureOf(catalogue.root, { run, number }, "picture");
  if (held.kind === "read")
    return { kind: "done", image: held.image, usage: held.usage };
  const copyProblem =
    held.kind === "unreadable"
      ? `. A copy of the picture arrived, and it cannot be used: ${held.reason}`
      : "";
  const look = await answerOr(
    () => ask.look(run),
    `the request was sent to ${studio}, and it could not say what became of it`,
    ask.isPaid,
  );
  if (look.kind === "done") return received(ask, number, look);
  return look.kind === "not-sent" ? unlisted(ask, number, copyProblem) : look;
}

function wasSentBefore({ catalogue, run }: NotDrawn, number: number): boolean {
  const names = ["picture", "unusable"] as const;
  if (
    names.some(
      (name) =>
        sentPictureOf(catalogue.root, { run, number }, name).kind !== "missing",
    )
  )
    return true;
  const found = catalogue.run(run);
  const ending =
    found.kind === "found" && found.value.kind === "infographic"
      ? (found.value.spending?.ending ?? null)
      : null;
  return ending !== null && ending !== "not-sent";
}

async function withNoSentRecord(
  ask: NotDrawn,
  number: number,
): Promise<
  Sent | Unreadable | { readonly kind: "not-sent"; readonly number: number }
> {
  if (wasSentBefore(ask, number)) return lookAtSent(ask, number);
  if (!ask.hasStarted) return { kind: "not-sent", number };
  try {
    const look = await ask.look(ask.run);
    if (look.kind === "not-sent") return { kind: look.kind, number };
    if (look.kind === "in-doubt" && look.sent !== true)
      return {
        kind: "unreadable",
        reason: `${messageText(look.message)}. This command sent nothing`,
      };
    const { catalogue, run, requestSha256, studio } = ask;
    await createSentRecord(catalogue.root, {
      run,
      number,
      requestSha256,
      studio,
    });
    return look.kind === "done" ? await received(ask, number, look) : look;
  } catch (error) {
    return {
      kind: "unreadable",
      reason: `${ask.studio} could not say whether it already has this request (${causeFrom(error).reason}), so nothing was sent`,
    };
  }
}

async function beforeDraw(
  ask: NotDrawn,
): Promise<
  Sent | Unreadable | { readonly kind: "not-sent"; readonly number: number }
> {
  const state = await sentStateOf(ask.catalogue, ask.run);
  if (state.kind === "unreadable") return state;
  if (state.kind === "not-sent") return withNoSentRecord(ask, state.number);
  const { requestSha256, studio } = state.record;
  return requestSha256 === ask.requestSha256 && studio === ask.studio
    ? lookAtSent(ask, state.record.number)
    : {
        kind: "unreadable",
        reason: `The sent record of Run ${ask.run.text} is for a different request or Studio, so nothing was sent`,
      };
}

export function isNotSent(answer: Pick<Asked, "kind">): boolean {
  return notSentCauseOf(answer.kind) !== undefined;
}

export async function lookAtRun(
  ask: NotDrawn,
): Promise<InfographicLook | Unreadable> {
  const before = await beforeDraw(ask);
  return before.kind === "not-sent" ? { kind: before.kind } : before;
}

export async function askStudio(ask: InfographicAsk): Promise<Asked> {
  const before = await beforeDraw(ask);
  if (before.kind !== "not-sent") return before;
  const { run, requestSha256, studio } = ask;
  const record = { run, number: before.number, requestSha256, studio };
  const made = await createSentRecord(ask.catalogue.root, record);
  if (made === "exists") return lookAtSent(ask, before.number);
  const answer = await answerOr(
    ask.draw,
    `the request was sent to ${studio}, and no answer came back`,
    ask.isPaid,
  );
  const notSentCause = notSentCauseOf(answer.kind);
  if (notSentCause !== undefined)
    await recordNotSent(ask.catalogue.root, record, notSentCause);
  return answer.kind === "done" ? received(ask, record.number, answer) : answer;
}
