import { ArtifactKey } from "../artifact/rules.ts";
import type { RunKey } from "../artifact/rules.ts";
import type { MemeImageRecord } from "../catalogue/artifact-record.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import type { RunRecord } from "../catalogue/run-record.ts";
import type { ImageResult, ImageLook, ImageCause } from "../shared/ports.ts";
import { messageText } from "./change-ending.ts";

type StateCause = ImageCause & { readonly repair: string };

type StateWords = {
  readonly message: string;
  readonly cause: StateCause | null;
  readonly costUsCents: number | null;
};

const paidWords: Readonly<Record<ImageCause["paid"], string>> = {
  yes: "It was paid for",
  no: "It was not paid for",
  unknown: "Nobody knows yet whether it was paid for",
};

function troubled(
  opening: string,
  trouble: ImageCause,
  repair: string,
  costUsCents: number | null = null,
): StateWords {
  const { causeCode, sent, paid } = trouble;
  const message = messageText(trouble.message);
  return {
    message: `${opening}: ${message}. The request was ${sent ? "sent" : "not sent"}. ${paidWords[paid]}. ${repair}`,
    cause: { causeCode, message, sent, paid, repair },
    costUsCents,
  };
}

function blockedReason(
  answer: Extract<ImageLook, { readonly kind: "blocked" }>,
): string {
  const { stage, categories } = answer;
  const where =
    stage === null
      ? "it gave no stage"
      : `it stopped at the ${stage === "input" ? "words" : "finished picture"}`;
  return categories.length === 0
    ? `${where} and gave no category`
    : `${where} for ${categories.join(", ")}`;
}

export function stateWords(run: RunKey, answer: ImageResult): StateWords {
  const unsent = { sent: false, paid: "no" } as const;
  switch (answer.kind) {
    case "not-sent":
      return troubled(
        `Run ${run.text} is waiting`,
        {
          causeCode: "not-sent",
          message: "the image Studio has not been asked for this picture",
          ...unsent,
        },
        "Run the same meme make command again to draw it.",
      );
    case "drawing":
      return {
        message: `Run ${run.text} is being drawn. Run meme look ${run.text} again in a moment.`,
        cause: null,
        costUsCents: null,
      };
    case "in-doubt":
      return troubled(
        `Run ${run.text} is in doubt`,
        answer,
        "It is never sent again. Look at the image Studio's own usage page before you start a new Run with meme make plan.",
      );
    case "blocked":
      return troubled(
        `The image Studio blocked Run ${run.text}`,
        {
          causeCode: "blocked",
          message: blockedReason(answer),
          sent: true,
          paid: "unknown",
        },
        "Change the scene in the Concept, then run meme make plan for a new Run.",
      );
    case "failed":
      return troubled(
        `Run ${run.text} failed`,
        answer,
        "Put that right, then run meme make plan for a new Run.",
        answer.usage?.usCents ?? null,
      );
    case "refused":
      return troubled(
        `The image Studio refused Run ${run.text}`,
        { causeCode: "refused", message: answer.cause, ...unsent },
        `${messageText(answer.repair)}.`,
      );
    case "done":
      return troubled(
        `Run ${run.text} is drawn`,
        {
          causeCode: "not-saved",
          message: "its picture is not saved in user state yet",
          sent: true,
          paid: "yes",
        },
        "Run the same meme make command again to save it; the request is not sent twice.",
        answer.usage.usCents,
      );
    default: {
      const unhandled: never = answer;
      return unhandled;
    }
  }
}

function costOf(usCents: number | null) {
  return usCents === null ? null : { kind: "real", usCents };
}

export function artifactState(catalogue: Catalogue, artifact: MemeImageRecord) {
  const { key, stage, provenance } = artifact;
  return {
    state: "done",
    artifact: key.text,
    stage,
    image: catalogue.imagePath(key, stage),
    cost: costOf(provenance.costUsCents),
    cause: null,
  } as const;
}

export function studioState(answer: ImageLook, words: StateWords) {
  return {
    state: answer.kind === "done" ? "not-saved" : answer.kind,
    artifact: null,
    stage: null,
    image: null,
    cost: costOf(words.costUsCents),
    cause: words.cause,
  };
}

type RunFound =
  | {
      readonly kind: "found";
      readonly record: RunRecord;
      readonly artifact: MemeImageRecord | null;
    }
  | { readonly kind: "missing" }
  | { readonly kind: "unreadable"; readonly reason: string };

export function findRun(catalogue: Catalogue, run: RunKey): RunFound {
  const record = catalogue.run(run);
  if (record.kind !== "found") return record;
  const artifact = catalogue.artifact(ArtifactKey.forRun(run));
  switch (artifact.kind) {
    case "unreadable":
      return artifact;
    case "missing":
      return { kind: "found", record: record.value, artifact: null };
    case "found":
      return artifact.value.kind === "meme-image"
        ? { kind: "found", record: record.value, artifact: artifact.value }
        : {
            kind: "unreadable",
            reason: `Run ${run.text} is a meme Run, and its Artifact record is of another kind`,
          };
    default: {
      const unhandled: never = artifact;
      return unhandled;
    }
  }
}
