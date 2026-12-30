import type { RunKey } from "../../../src/artifact/rules.ts";
import { requestJson, storedReferencesOf } from "../../../src/concept/rules.ts";
import type { ImageRequest } from "../../../src/concept/rules.ts";
import { sha256Of } from "../../../src/keep/rules.ts";
import type {
  ImageLook,
  ImageRemoveAnswer,
  ImageResult,
  ImageStudioHeld,
  ImageStudioPort,
  ImageYes,
} from "../../../src/shared/ports.ts";

type DrawingImageLook = Exclude<
  ImageLook,
  | { readonly kind: "waiting" }
  | { readonly kind: "done"; readonly form: "handed-in" }
>;
type DrawingImageResult = Exclude<
  ImageResult,
  | { readonly kind: "waiting" }
  | { readonly kind: "done"; readonly form: "handed-in" }
>;

const madeUpPng = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR42mNgAAAAAgAB5Sfe/AAAAABJRU5ErkJggg==",
    "base64",
  ),
);

type Script = Exclude<DrawingImageResult, { readonly kind: "done" }>;

export const noClearAnswer = {
  kind: "in-doubt",
  causeCode: "made-up-cause",
  message: "The made-up provider stopped",
  sent: true,
  paid: "unknown",
} as const;

type Storage = {
  readonly runs: Map<string, Held>;
  readonly sent: ImageRequest[];
  readonly lostRuns: Set<string>;
  drawingRun: string | null;
};

type Held = { readonly requestSha256: string; look: DrawingImageLook };

export class FakeImageStudio implements ImageStudioPort {
  readonly capabilities = {
    kind: "draw",
    studio: "fake-image-studio",
    estimateUsCents: { "1024x1024": 5, "1024x1536": 7, "1536x1024": 6 },
  } as const;
  readonly sent: ImageRequest[];
  readonly calls: string[] = [];
  answer: Script | undefined;
  costFrom: "usage" | "estimate" = "usage";
  lastYes: ImageYes | undefined;
  onSend: ((request: ImageRequest) => void) | undefined;
  onReady: (() => void) | undefined;
  onRemove: ((run: RunKey) => void) | undefined;
  removeAnswer: ImageRemoveAnswer | undefined;
  private readonly storage: Storage;
  private readonly runs: Map<string, Held>;
  private gate:
    | { readonly reached: () => void; readonly released: Promise<void> }
    | undefined;

  constructor(
    answer?: Script,
    storage: Storage = {
      runs: new Map(),
      sent: [],
      lostRuns: new Set(),
      drawingRun: null,
    },
  ) {
    this.answer = answer;
    this.storage = storage;
    this.runs = storage.runs;
    this.sent = storage.sent;
  }

  loseRun(run: string): void {
    this.runs.delete(run);
    this.storage.lostRuns.add(run);
  }

  reopen(): FakeImageStudio {
    return new FakeImageStudio(this.answer, this.storage);
  }

  holdNextDraw(): {
    readonly reached: Promise<void>;
    readonly release: () => void;
  } {
    const reached = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    this.gate = { reached: reached.resolve, released: released.promise };
    return { reached: reached.promise, release: released.resolve };
  }

  look(run: RunKey): Promise<DrawingImageLook> {
    this.calls.push(`look ${run.text}`);
    return Promise.resolve(
      this.runs.get(run.text)?.look ?? { kind: "not-sent" },
    );
  }

  hasRunFolder(run: RunKey): Promise<boolean> {
    return Promise.resolve(!this.storage.lostRuns.has(run.text));
  }

  busy(): Promise<ImageStudioHeld> {
    return Promise.resolve(
      this.storage.drawingRun === null
        ? { busy: false }
        : { busy: true, cause: "The image Studio is drawing a picture" },
    );
  }

  remove(run: RunKey): Promise<ImageRemoveAnswer> {
    this.calls.push(`remove ${run.text}`);
    this.onRemove?.(run);
    if (this.removeAnswer !== undefined)
      return Promise.resolve(this.removeAnswer);
    if (this.storage.drawingRun !== null)
      return Promise.resolve({
        kind: "busy",
        cause: "The image Studio is currently drawing a picture.",
        repair:
          "Wait for the picture to finish drawing, then run the same meme remove command again.",
      });
    if (!this.runs.has(run.text)) return Promise.resolve({ kind: "missing" });
    this.runs.delete(run.text);
    return Promise.resolve({ kind: "cleared", left: [] });
  }

  async draw(
    request: ImageRequest,
    yes: ImageYes,
    signal: AbortSignal,
  ): Promise<DrawingImageResult> {
    this.lastYes = yes;
    this.calls.push(`draw ${request.run.text}`);
    const requestSha256 = sha256Of(
      new TextEncoder().encode(
        JSON.stringify({
          ...requestJson(request),
          studio: this.capabilities.studio,
        }),
      ),
    );
    const before = this.runs.get(request.run.text);
    if (before !== undefined)
      return before.requestSha256 === requestSha256
        ? before.look
        : {
            kind: "refused",
            cause: "This run was used for a different request",
            repair: "Ask for a new run",
          };
    if (signal.aborted) return { kind: "not-sent" };
    if (this.storage.drawingRun !== null)
      return {
        kind: "refused",
        cause:
          "Another picture command is at work, so this command sent nothing.",
        repair:
          "Wait for the other picture command to finish, then run the same command again. It never sends the same request twice.",
      };
    if (this.answer?.kind === "refused" || this.answer?.kind === "not-sent")
      return this.answer;
    const held: Held = { requestSha256, look: { kind: "drawing" } };
    this.runs.set(request.run.text, held);
    this.storage.drawingRun = request.run.text;
    this.sent.push(request);
    this.onSend?.(request);
    const gate = this.gate;
    this.gate = undefined;
    try {
      gate?.reached();
      await gate?.released;
      const { run, references, ...rest } = request;
      const sent = { ...rest, references: storedReferencesOf(references) };
      held.look = this.answer ?? {
        kind: "done",
        form: "drawn",
        image: this.imageFor(run),
        sent,
        usage: { usCents: 6.4, costFrom: this.costFrom },
      };
      return held.look;
    } finally {
      if (this.storage.drawingRun === request.run.text)
        this.storage.drawingRun = null;
    }
  }

  private imageFor(run: RunKey): Uint8Array {
    return new Uint8Array([
      ...madeUpPng,
      ...new TextEncoder().encode(run.text),
    ]);
  }
}
