import type { ImageUsage, InfographicAnswer } from "../shared/ports.ts";
import { messageText } from "./change-ending.ts";

type InfographicStop =
  | Exclude<InfographicAnswer, { readonly kind: "done" }>
  | { readonly kind: "refused"; readonly message: string }
  | { readonly kind: "held"; readonly message: string }
  | { readonly kind: "stopped"; readonly reason: string }
  | { readonly kind: "preview"; readonly artifact: string }
  | { readonly kind: "not-kept"; readonly message: string }
  | { readonly kind: "unfinished"; readonly message: string }
  | {
      readonly kind: "kept";
      readonly note: string;
      readonly readable?: {
        readonly name: string;
        readonly link: string;
        readonly sealed: string | null;
      };
    };

type InfographicAbout = {
  readonly name: string;
  readonly picture: string | null;
  readonly studio: string | null;
};

const minute = 60_000;

function limitTime(until: string | null): string {
  const time = until === null ? Number.NaN : Date.parse(until);
  return Number.isNaN(time)
    ? "The Studio did not say when it takes requests again. Try again tomorrow."
    : `Try again after ${new Date(Math.ceil(time / minute) * minute).toISOString().slice(0, 16).replace("T", " ")} UTC.`;
}

function costText(usage: ImageUsage | null): string {
  if (usage === null) return "";
  const about = usage.costFrom === "estimate" ? "about " : "";
  return ` It cost ${about}${String(usage.usCents)} US cents.`;
}

function paidText(paid: "yes" | "no" | "unknown"): string {
  switch (paid) {
    case "yes":
      return "";
    case "no":
      return " It cost nothing.";
    case "unknown":
      return " It may have cost money.";
    default: {
      const unhandled: never = paid;
      return unhandled;
    }
  }
}

const sameCommand = "run the same infographic make command, with the same yes";
const newPlan =
  "Next: run infographic make plan again for a new Run, whenever you like.";
const fetchAgain = `Next: ${sameCommand}, to fetch it again. Try again now. If the file is broken again, run infographic make plan for a new Run.`;

function stopText(stop: InfographicStop, studio: string): string {
  switch (stop.kind) {
    case "refused":
      return `This command sent nothing to a Studio. ${stop.message} Try again once that is done.`;
    case "held":
      return `This command sent nothing to a Studio. ${stop.message}`;
    case "not-taken":
      return `${studio} did not get the request, and nothing was paid: ${messageText(stop.cause)}. Next: ${messageText(stop.repair)}. Try again once that is done.`;
    case "sign-in":
      return `${studio} needs you to sign in, so it did not take the request. Next: ${messageText(stop.repair)}, then ${sameCommand}. Try again as soon as you are signed in.`;
    case "limit":
      return `${studio} has reached its limit, so it did not take the request. Next: ${sameCommand}, once the limit has passed. ${limitTime(stop.until)}`;
    case "drawing":
      return `${studio} is still drawing it. Next: ${sameCommand}, to collect the picture; the request is not sent twice. Try again in a few minutes.`;
    case "blocked":
      return `${studio} refused to draw it: ${messageText(stop.cause)}. Next: change what it refused, then run infographic make plan for a new Run. Try again once that is changed.`;
    case "failed":
      return `${studio} gave no usable picture: ${messageText(stop.message)}.${stop.usage === null ? paidText(stop.paid) : costText(stop.usage)} ${stop.causeCode === "broken-picture" && stop.paid === "no" ? fetchAgain : newPlan}`;
    case "in-doubt":
      return `It is in doubt: ${messageText(stop.message)}.${paidText(stop.paid)} The request is never sent again. Next: look in ${studio} for the picture. Try the same command again at any time; it only looks.`;
    case "stopped":
      return `The change stopped before it was finished: ${stop.reason}. Next: ${sameCommand}, to see how far it got; the request is not sent twice. Try again now.`;
    case "preview":
      return `Its Preview ${stop.artifact} is waiting for you. Next: check it with infographic check ${stop.artifact}. There is nothing to try again.`;
    case "not-kept":
      return `${stop.message} Try again once that is done.`;
    case "unfinished":
      return `${stop.message} Try again now.`;
    case "kept": {
      if (stop.readable === undefined)
        return `It is final, and your Keep folder holds its copy.${stop.note} There is nothing more to do.`;
      const sealed =
        stop.readable.sealed !== null
          ? ` Sealed copy: ${stop.readable.sealed}.`
          : stop.note;
      return `It is final, and your Keep folder holds its copy. Readable copy (${stop.readable.name}): ${stop.readable.link}.${sealed} There is nothing more to do.`;
    }
    default: {
      const unhandled: never = stop;
      return unhandled;
    }
  }
}

export function infographicEndingText(
  { name, picture, studio }: InfographicAbout,
  stop: InfographicStop,
): string {
  const place = picture === null ? "" : ` Picture: ${picture}.`;
  return `Infographic ${JSON.stringify(name)}.${place} ${stopText(stop, studio ?? "The Studio")}`;
}
