import { ArtifactKey } from "../artifact/rules.ts";
import type { RunKey } from "../artifact/rules.ts";
import type { MemeImageRecord } from "../catalogue/artifact-record.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import type { ActiveRunRecord, RunRecord } from "../catalogue/run-record.ts";
import type {
  ImageCause,
  ImageLook,
  ImageResult,
  ImageStudioPort,
  ImageUsage,
  RecordedImageStudio,
} from "../shared/ports.ts";
import { messageText } from "./change-ending.ts";

type StateCause =
  | (ImageCause & { readonly repair: string })
  | {
      readonly causeCode: "waiting" | "not-saved";
      readonly message: string;
      readonly repair: string;
    };

type StateWords = {
  readonly message: string;
  readonly cause: StateCause | null;
  readonly usage: ImageUsage | null;
};

const paidWords: Readonly<Record<ImageCause["paid"], string>> = {
  yes: "It was paid for",
  no: "It was not paid for",
  unknown: "Nobody knows yet whether it was paid for",
};

function sentWords(sent: ImageCause["sent"]): string {
  switch (sent) {
    case true:
      return "The request was sent";
    case false:
      return "The request was not sent";
    case "unknown":
      return "Nobody knows yet whether the request was sent";
    default: {
      const unhandled: never = sent;
      return unhandled;
    }
  }
}

function troubled(
  opening: string,
  trouble: ImageCause,
  repair: string,
  usage: ImageUsage | null = null,
): StateWords {
  const { causeCode, sent, paid } = trouble;
  const message = messageText(trouble.message);
  return {
    message: `${opening}: ${message}. ${sentWords(sent)}. ${paidWords[paid]}. ${repair}`,
    cause: { causeCode, message, sent, paid, repair },
    usage,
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
    case "waiting": {
      const message = messageText(answer.message);
      const repair = messageText(answer.repair);
      return {
        message: `${message}. ${repair}.`,
        cause: { causeCode: "waiting", message, repair },
        usage: null,
      };
    }
    case "drawing":
      return {
        message: `Run ${run.text} is being drawn. Run meme look ${run.text} again in a moment.`,
        cause: null,
        usage: null,
      };
    case "in-doubt":
      return troubled(
        `Run ${run.text} is in doubt`,
        answer,
        answer.sent === "unknown"
          ? `When that is put right, run meme look ${run.text} again.`
          : "It is never sent again. Look at the image Studio's own usage page before you start a new Run with meme make plan.",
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
        answer.usage,
      );
    case "refused":
      return troubled(
        `The image Studio refused Run ${run.text}`,
        { causeCode: "refused", message: answer.cause, ...unsent },
        `${messageText(answer.repair)}.`,
      );
    case "done":
      if (answer.form === "handed-in") {
        const repair = "Run the same meme make command again to save it.";
        return {
          message: `Run ${run.text} has a handed-in picture that is not saved in user state yet. ${repair}`,
          cause: {
            causeCode: "not-saved",
            message: "its picture is not saved in user state yet",
            repair,
          },
          usage: null,
        };
      }
      return troubled(
        `Run ${run.text} is drawn`,
        {
          causeCode: "not-saved",
          message:
            answer.usage.costFrom === "estimate"
              ? `its picture is not saved in user state yet (it cost about ${String(answer.usage.usCents)} US cents)`
              : "its picture is not saved in user state yet",
          sent: true,
          paid: "yes",
        },
        "Run the same meme make command again to save it; the request is not sent twice.",
        answer.usage,
      );
    default: {
      const unhandled: never = answer;
      return unhandled;
    }
  }
}

function costOf(usage: ImageUsage | null) {
  return usage === null
    ? null
    : {
        kind:
          usage.costFrom === "estimate"
            ? ("estimate" as const)
            : ("real" as const),
        usCents: usage.usCents,
      };
}

export function artifactState(catalogue: Catalogue, artifact: MemeImageRecord) {
  const { key, stage, provenance } = artifact;
  return {
    state: "done",
    artifact: key.text,
    stage,
    image: catalogue.imagePath(key, stage),
    cost:
      provenance.kind === "drawn"
        ? costOf({
            usCents: provenance.costUsCents,
            costFrom: provenance.costFrom ?? "usage",
          })
        : null,
    cause: null,
    ...(provenance.answers === undefined
      ? {}
      : { answers: provenance.answers }),
  } as const;
}

export function studioState(answer: ImageLook, words: StateWords) {
  return {
    state: answer.kind === "done" ? "not-saved" : answer.kind,
    artifact: null,
    stage: null,
    image: null,
    cost: costOf(words.usage),
    cause: words.cause,
  };
}

export function runMatchesStudio(
  record: ActiveRunRecord,
  studio: Pick<RecordedImageStudio, "capabilities">,
): boolean {
  if (studio.capabilities.kind === "draw")
    return (
      record.imageStudio.kind === "studio" &&
      record.imageStudio.studio === studio.capabilities.studio
    );
  return record.imageStudio.kind === "hand-in";
}

export function commandNote(studio: ImageStudioPort): string {
  return studio.capabilities.kind === "draw"
    ? " This command sent nothing to an image Studio and spent nothing."
    : "";
}

export function notMemeRunText(run: RunKey): string {
  return `Run ${run.text} is an infographic Run, not a meme Run.`;
}

type RunFound =
  | {
      readonly kind: "found";
      readonly record: Exclude<RunRecord, { readonly kind: "infographic" }>;
      readonly artifact: MemeImageRecord | null;
    }
  | { readonly kind: "infographic" }
  | { readonly kind: "missing" }
  | { readonly kind: "unreadable"; readonly reason: string };

export async function listMemeRunNames(catalogue: Catalogue): Promise<
  | {
      readonly ok: true;
      readonly runs: readonly string[];
      readonly artifacts: readonly string[];
    }
  | {
      readonly ok: false;
      readonly causeCode: "DOMAIN_STATE_UNREADABLE";
      readonly message: string;
    }
> {
  const runs = await catalogue.folderNames("runs");
  if (runs.kind === "unlisted")
    return {
      ok: false,
      causeCode: "DOMAIN_STATE_UNREADABLE",
      message: `The catalogue folder ${runs.folder} under the state folder cannot be listed (${runs.code}).`,
    };
  const artifacts = await catalogue.folderNames("artifacts");
  if (artifacts.kind === "unlisted")
    return {
      ok: false,
      causeCode: "DOMAIN_STATE_UNREADABLE",
      message: `The catalogue folder ${artifacts.folder} under the state folder cannot be listed (${artifacts.code}).`,
    };
  return { ok: true, runs: runs.names, artifacts: artifacts.names };
}

export function findRun(catalogue: Catalogue, run: RunKey): RunFound {
  const record = catalogue.run(run);
  if (record.kind !== "found") return record;
  const { value } = record;
  if (value.kind === "infographic") return { kind: value.kind };
  const artifact = catalogue.artifact(ArtifactKey.forRun(run));
  switch (artifact.kind) {
    case "unreadable":
      return artifact;
    case "missing":
      return { kind: "found", record: value, artifact: null };
    case "found":
      return artifact.value.kind === "meme-image"
        ? { kind: "found", record: value, artifact: artifact.value }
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
