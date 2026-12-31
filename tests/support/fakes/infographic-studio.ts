import type { RunKey } from "../../../src/artifact/rules.ts";
import type {
  InfographicStudioPlan,
  NoteRequest,
  OutlineRequest,
} from "../../../src/infographic/rules.ts";
import type { StudioMark } from "../../../src/keep/rules.ts";
import type {
  InfographicAnswer,
  InfographicLook,
  NoteInfographicStudio,
  OutlineInfographicStudio,
} from "../../../src/shared/ports.ts";
import { createPictureBytes } from "../picture-bytes.ts";

export const noteCharacterLimit = 2000;

type Usage = { readonly usCents: number; readonly costFrom: "usage" };
type Answer = Exclude<InfographicAnswer, { readonly kind: "done" }>;

class PretendDrawing<Request> {
  readonly sent: { readonly run: string; readonly request: Request }[] = [];
  readonly looks: string[] = [];
  answer: Answer | Error | undefined;
  image: Uint8Array = createPictureBytes({
    width: 4,
    height: 4,
    colorType: 6,
    bitDepth: 8,
    interlace: 0,
    seed: 1,
  });
  isLate = false;
  onSend: (() => Promise<void> | void) | undefined;
  onLook: (() => void) | undefined;
  private readonly runs = new Map<string, InfographicLook>();
  usage: Usage | null;

  constructor(usage: Usage | null) {
    this.usage = usage;
  }

  finish(run: string): void {
    this.runs.set(run, { kind: "done", image: this.image, usage: this.usage });
  }

  look(run: RunKey): Promise<InfographicLook> {
    this.looks.push(run.text);
    this.onLook?.();
    return Promise.resolve(
      (this.isLate ? undefined : this.runs.get(run.text)) ?? {
        kind: "not-sent",
      },
    );
  }

  async draw(run: RunKey, request: Request): Promise<InfographicAnswer> {
    const { answer } = this;
    if (answer instanceof Error) {
      this.sent.push({ run: run.text, request });
      throw answer;
    }
    if (
      answer?.kind === "limit" ||
      answer?.kind === "sign-in" ||
      answer?.kind === "not-taken"
    )
      return answer;
    this.sent.push({ run: run.text, request });
    this.runs.set(run.text, { kind: "drawing" });
    await this.onSend?.();
    const ending = answer ?? {
      kind: "done",
      image: this.image,
      usage: this.usage,
    };
    this.runs.set(run.text, ending);
    return ending;
  }
}

class PretendStudio<Request> {
  readonly drawing: PretendDrawing<Request>;

  constructor(usage: Usage | null) {
    this.drawing = new PretendDrawing<Request>(usage);
  }

  look(run: RunKey): Promise<InfographicLook> {
    return this.drawing.look(run);
  }

  draw(run: RunKey, request: Request): Promise<InfographicAnswer> {
    return this.drawing.draw(run, request);
  }
}

export class FakeNoteInfographicStudio
  extends PretendStudio<NoteRequest>
  implements NoteInfographicStudio
{
  readonly takes = "note";
  readonly studio = "fake-note-studio";
  readonly madeBy: StudioMark;
  readonly styles = ["sketch", "bold"];
  readonly asked: NoteRequest[] = [];

  constructor(madeBy: StudioMark = "fake") {
    super(null);
    this.madeBy = madeBy;
  }

  plan(request: NoteRequest): InfographicStudioPlan {
    this.asked.push(request);
    if (request.source.text.length > noteCharacterLimit)
      return {
        kind: "refused",
        cause: `${this.studio} takes a note of at most ${String(noteCharacterLimit)} characters`,
        repair: "Shorten the note.",
      };
    return {
      kind: "planned",
      gets: "the whole note and its name",
      usCents: null,
      copies: [
        { what: "the note", deleteAt: "https://studio.example/notes" },
        { what: "the picture", deleteAt: "https://studio.example/pictures" },
      ],
      followed: ["shape", "detail", "style"],
    };
  }
}

export class FakeOutlineInfographicStudio
  extends PretendStudio<OutlineRequest>
  implements OutlineInfographicStudio
{
  readonly takes = "outline";
  readonly studio = "fake-outline-studio";
  readonly madeBy: StudioMark;
  readonly styles: readonly string[] = [];
  readonly asked: OutlineRequest[] = [];

  constructor(madeBy: StudioMark = "fake") {
    super({ usCents: 6.5, costFrom: "usage" });
    this.madeBy = madeBy;
  }

  plan(request: OutlineRequest): InfographicStudioPlan {
    this.asked.push(request);
    return request.shape === "wide" && request.detail === "detailed"
      ? {
          kind: "refused",
          cause: `${this.studio} has no wide picture with detailed text`,
          repair: "Pass --detail standard or --shape tall.",
        }
      : {
          kind: "planned",
          gets: "the Outline and never the note",
          usCents: request.shape === "wide" ? 6 : 7,
          copies: [],
          followed: ["shape"],
        };
  }
}
