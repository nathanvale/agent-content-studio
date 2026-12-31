import type { RunKey } from "../artifact/rules.ts";
import { takeawayLimit, takeawayWordLimit } from "../infographic/rules.ts";
import type {
  InfographicStudioPlan,
  NoteRequest,
} from "../infographic/rules.ts";
import { pictureByteLimit } from "../shared/picture-bytes.ts";
import type {
  InfographicAnswer,
  InfographicLook,
  NoteInfographicStudio,
} from "../shared/ports.ts";
import { NotebookJobs } from "./jobs.ts";
import type { JobAnswer, JobLook, NotebookTools } from "./jobs.ts";

const styleNames = {
  "sketch-note": "sketch_note",
  professional: "professional",
  "bento-grid": "bento_grid",
  editorial: "editorial",
  instructional: "instructional",
  bricks: "bricks",
  clay: "clay",
  anime: "anime",
  kawaii: "kawaii",
  scientific: "scientific",
} as const satisfies Record<string, string>;

const orientations = { tall: "portrait", wide: "landscape" } as const;
const noteWordLimit = 500_000;
const focusCharacterLimit = 5000;
const notebookPage = "https://notebooklm.google.com";

function notebookNameOf(run: RunKey): string {
  return `Content Studio ${run.text}`;
}

function focusTextOf({
  keyMessage,
  focus,
}: Pick<NoteRequest, "keyMessage" | "focus">): string {
  return [
    `Get this one message across above all else: ${keyMessage}`,
    `Show 1 to ${String(takeawayLimit)} takeaways. Give each one fewer than ${String(takeawayWordLimit)} words and a picture that matches it.`,
    "Lay it out with a clear reading direction, white space and strong contrast.",
    ...(focus === null ? [] : [`Focus on: ${focus}`]),
  ].join("\n");
}

function optionsOf(request: NoteRequest): readonly string[] {
  const style = Object.entries(styleNames).find(
    ([name]) => name === request.style,
  )?.[1];
  return [
    "--orientation",
    orientations[request.shape],
    "--detail",
    request.detail,
    ...(style === undefined ? [] : ["--style", style]),
    `--focus=${focusTextOf(request)}`,
  ];
}

function endingOf(
  answer: Exclude<JobLook, { readonly kind: "not-started" }>,
): Exclude<InfographicLook, { readonly kind: "not-sent" }> {
  switch (answer.kind) {
    case "running":
      return { kind: "drawing" };
    case "completed":
      return { kind: "done", image: answer.file, usage: null };
    case "failed":
      return {
        kind: "failed",
        causeCode: "studio-failed",
        message:
          "NotebookLM started it and could not finish it. NotebookLM does not say whether it counts towards your limit",
        sent: true,
        paid: "no",
        usage: null,
      };
    case "unclear":
      return {
        kind: "in-doubt",
        causeCode: "studio-unclear",
        message: answer.cause,
        sent: true,
        paid: "no",
      };
    default: {
      const unhandled: never = answer;
      return unhandled;
    }
  }
}

function drawAnswerOf(answer: JobAnswer): InfographicAnswer {
  switch (answer.kind) {
    case "limit":
    case "sign-in":
      return answer;
    case "not-ready":
      return {
        kind: "not-taken",
        cause: answer.cause,
        repair: `${answer.repair}, then run the same infographic make command`,
      };
    case "running":
    case "completed":
    case "failed":
    case "unclear":
      return endingOf(answer);
    default: {
      const unhandled: never = answer;
      return unhandled;
    }
  }
}

function refusalOf(request: NoteRequest): InfographicStudioPlan | null {
  const { source } = request;
  if (source.text.trim() === "")
    return {
      kind: "refused",
      cause: "The note is empty, and NotebookLM takes no empty note",
      repair: "Write the note first.",
    };
  const words = source.text.split(/\s+/u).filter((word) => word !== "").length;
  if (words > noteWordLimit)
    return {
      kind: "refused",
      cause: `The note has ${String(words)} words, and NotebookLM takes at most ${String(noteWordLimit)}`,
      repair: "Shorten the note. It is never cut for you.",
    };
  const { length } = focusTextOf(request);
  return length > focusCharacterLimit
    ? {
        kind: "refused",
        cause: `The request to NotebookLM has ${String(length)} characters, and Content Studio sends at most ${String(focusCharacterLimit)}`,
        repair:
          "Shorten the key message or the focus. They are never cut for you.",
      }
    : null;
}

function planOf(request: NoteRequest): InfographicStudioPlan {
  return (
    refusalOf(request) ?? {
      kind: "planned",
      gets: "the whole note, the key message, the focus if you gave one, and requests about the takeaways and layout",
      usCents: null,
      copies: [
        {
          what: "the note, in a Notebook named after this Run",
          deleteAt: notebookPage,
        },
        {
          what: "the picture, in the same Notebook",
          deleteAt: notebookPage,
        },
      ],
      followed: ["shape", "detail", "style"],
    }
  );
}

export function notebookInfographicStudio(
  tools: NotebookTools,
): NoteInfographicStudio {
  const jobs = new NotebookJobs(tools, {
    type: "infographic",
    fileName: "infographic.png",
    fileLimitBytes: pictureByteLimit,
  });
  return {
    takes: "note",
    studio: "NotebookLM",
    madeBy: "real",
    styles: Object.keys(styleNames),
    plan: planOf,
    look: async (run) => {
      const look = await jobs.look(notebookNameOf(run));
      return look.kind === "not-started"
        ? { kind: "not-sent" }
        : endingOf(look);
    },
    draw: async (run, request, signal, start) =>
      drawAnswerOf(
        await jobs.make(
          {
            name: notebookNameOf(run),
            text: request.source.text,
            options: optionsOf(request),
          },
          { signal, start },
        ),
      ),
  };
}
