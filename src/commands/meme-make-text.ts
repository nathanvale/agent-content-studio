import type { RunKey } from "../artifact/rules.ts";
import type { MemeImageRecord } from "../catalogue/artifact-record.ts";
import { messageText } from "./change-ending.ts";
import type { MemeEnding } from "./meme-run.ts";
import { stateWords } from "./meme-state.ts";

export const makeAgain = "the same meme make command";

export function stoppedText(ending: MemeEnding): string {
  if (ending.kind === "refused")
    return `${ending.message} No picture was asked for.`;
  if (ending.kind === "threw") return `The change stopped: ${ending.reason}.`;
  if (ending.kind === "answered" && ending.answer.kind === "refused")
    return `${messageText(ending.answer.cause)}. ${messageText(ending.answer.repair)}.`;
  return "A step was not confirmed.";
}

export function nothingByCommand(kind: "draw" | "hand-in"): string {
  return kind === "hand-in"
    ? "This command saved nothing"
    : "This command sent nothing to an image Studio and spent nothing";
}

export function answerText(
  run: RunKey,
  ending: MemeEnding,
  only?: "drawing" | "in-doubt",
): string | null {
  if (ending.kind !== "answered") return null;
  const { answer } = ending;
  return only === undefined || answer.kind === only
    ? stateWords(run, answer).message
    : null;
}

export function isWaiting(ending: MemeEnding): boolean {
  return ending.kind === "answered" && ending.answer.kind === "waiting";
}

export function previewMessage(saved: MemeImageRecord, number: number): string {
  const key = saved.key.text;
  const tryTag = number >= 2 ? ` (try ${String(number)})` : "";
  if (saved.provenance.kind !== "drawn")
    return `Preview ${key}${tryTag} is ready from the handed-in picture. Look at the picture, then run artifact promote plan ${key} to approve it.`;
  const about = saved.provenance.costFrom === "estimate" ? "about " : "";
  return `Preview ${key}${tryTag} is ready. It cost ${about}${String(saved.provenance.costUsCents)} US cents. Look at the picture, then run artifact promote plan ${key} to approve it.`;
}

export function partialText(
  run: RunKey,
  studioKind: "draw" | "hand-in",
  stopped: string,
  stored: string,
): string {
  return studioKind === "hand-in"
    ? `Run ${run.text} is not finished. ${stopped}${stored} Run meme look ${run.text} to see its state, then ${makeAgain} again.`
    : `Run ${run.text} is not finished. ${stopped}${stored} Run meme look ${run.text} to see its state, then ${makeAgain} again; the request is not sent twice.`;
}

export function partialOutcome(
  run: RunKey,
  ending: MemeEnding,
  unfinished: string,
): {
  readonly causeCode: "DOMAIN_IMAGE_DRAWING" | "DOMAIN_CHANGE_PARTIAL";
  readonly message: string;
} {
  const drawing = answerText(run, ending, "drawing");
  return drawing === null
    ? { causeCode: "DOMAIN_CHANGE_PARTIAL", message: unfinished }
    : { causeCode: "DOMAIN_IMAGE_DRAWING", message: drawing };
}

export function unknownOutcome(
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
