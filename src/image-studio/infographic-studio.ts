import type { RunKey } from "../artifact/rules.ts";
import { textLimit } from "../concept/rules.ts";
import type { RequestContent } from "../concept/rules.ts";
import type {
  InfographicSettings,
  InfographicStudioPlan,
  OutlineRequest,
} from "../infographic/rules.ts";
import type {
  DrawProblem,
  ImageYes,
  InfographicAnswer,
  InfographicLook,
  OutlineInfographicStudio,
  ProgramStart,
} from "../shared/ports.ts";
import type { PictureProgramStudio } from "./image-studio.ts";
import { captionInstruction } from "./rules.ts";
import type { DrawImageLook } from "./run-look.ts";

type WrappedStudio = Pick<
  PictureProgramStudio,
  "capabilities" | "look" | "draw"
> & { readonly drawProblem?: DrawProblem | null };

const sizes = { tall: "1024x1536", wide: "1536x1024" } as const;

const detailInstructions: Readonly<
  Record<InfographicSettings["detail"], string>
> = {
  concise: "Keep every picture simple, with few details.",
  standard: "Give every picture a moderate amount of detail.",
  detailed: "Give every picture rich detail.",
};

const drawingInstructions = [
  "Draw one finished infographic with a clear reading direction, white space and strong contrast.",
  'Letter each takeaway, without its label, exactly as written after "words:", beside its own picture. Draw a quote mark only where its words have one.',
  "Draw the caption without its outer double quotes.",
  "Make the caption the largest words. Add no other words, numbers, logos or signatures.",
] as const;

function promptFor(request: OutlineRequest): string {
  return [
    ...drawingInstructions,
    detailInstructions[request.detail],
    `Layout: ${request.layout}`,
    ...request.takeaways.flatMap(({ words, picture }, at) => [
      `Takeaway ${String(at + 1)} words: ${words}`,
      `Takeaway ${String(at + 1)} picture: ${picture}`,
    ]),
  ].join("\n");
}

function contentFor(request: OutlineRequest): RequestContent {
  return {
    caption: request.keyMessage,
    prompt: promptFor(request),
    size: sizes[request.shape],
    quality: "medium",
    references: [],
  };
}

function infographicLookOf(look: DrawImageLook): InfographicLook {
  switch (look.kind) {
    case "not-sent":
    case "drawing":
    case "in-doubt":
      return look;
    case "done":
      return { kind: "done", image: look.image, usage: look.usage };
    case "blocked": {
      const about = [look.stage ?? "no stage given", ...look.categories];
      return {
        kind: "blocked",
        cause: `Its safety check stopped the picture (${about.join(", ")})`,
      };
    }
    case "failed": {
      const { causeCode, message, paid, usage, sent } = look;
      return sent === true
        ? { kind: "failed", causeCode, message, paid, usage, sent }
        : { kind: "in-doubt", causeCode, message, paid, sent };
    }
    default: {
      const unhandled: never = look;
      return unhandled;
    }
  }
}

export class OpenAiInfographicStudio implements OutlineInfographicStudio {
  readonly takes = "outline";
  readonly studio: string;
  readonly madeBy = "real";
  readonly styles: readonly string[] = [];
  readonly drawProblem: DrawProblem | null;
  private readonly images: WrappedStudio;

  constructor(images: WrappedStudio) {
    this.images = images;
    this.studio = images.capabilities.studio;
    this.drawProblem = images.drawProblem ?? null;
  }

  plan(request: OutlineRequest): InfographicStudioPlan {
    if (request.style !== null)
      return {
        kind: "refused",
        cause: `${this.studio} has no styles to choose from`,
        repair: "Leave out --style, and describe the look in the layout.",
      };
    const sends = contentFor(request);
    if (sends.prompt.length > textLimit)
      return {
        kind: "refused",
        cause: `The Outline makes a request of ${String(sends.prompt.length)} characters, and ${this.studio} takes at most ${String(textLimit)}`,
        repair: "Shorten the layout or what to draw for each takeaway.",
      };
    return {
      kind: "planned",
      gets: "the Outline without its line numbers, and never the note or its name",
      usCents: this.images.capabilities.estimateUsCents[sends.size],
      copies: [
        {
          what: "a copy of the request and the picture, for as long as OpenAI's own data rules say",
          deleteAt: null,
        },
      ],
      followed: ["shape"],
      sends,
      instructions: [
        ...drawingInstructions,
        detailInstructions[request.detail],
        captionInstruction(sends.caption),
      ],
    };
  }

  async look(run: RunKey): Promise<InfographicLook> {
    return infographicLookOf(await this.images.look(run));
  }

  async draw(
    run: RunKey,
    request: OutlineRequest,
    yes: ImageYes,
    signal: AbortSignal,
    start?: ProgramStart,
  ): Promise<InfographicAnswer> {
    const answer = await this.images.draw(
      { run, ...contentFor(request), references: [] },
      yes,
      signal,
      start,
    );
    if (answer.kind === "refused")
      return this.refused(run, answer.cause, answer.repair);
    const look = infographicLookOf(answer);
    return look.kind === "not-sent"
      ? {
          kind: "not-taken",
          cause: "The command was stopped before the request was sent",
          repair: "Run the same infographic make command again",
        }
      : look;
  }

  private async refused(
    run: RunKey,
    cause: string,
    repair: string,
  ): Promise<InfographicAnswer> {
    const look = await this.images.look(run);
    return look.kind === "not-sent" ||
      (look.kind === "in-doubt" && look.sent !== true)
      ? {
          kind: "not-taken",
          cause,
          repair: repair.replace(
            "meme make plan again and give the new yes",
            "infographic make plan again and use the command it gives. If that is refused the same way, build and install the picture program again",
          ),
        }
      : {
          kind: "in-doubt",
          causeCode: "refused-after-sending",
          message: cause,
          sent: "unknown",
          paid: "unknown",
        };
  }
}
