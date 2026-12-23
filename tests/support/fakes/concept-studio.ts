import type { RunKey } from "../../../src/artifact/rules.ts";
import { requestSha256Of } from "../../../src/concept/rules.ts";
import type { ConceptRequest } from "../../../src/concept/rules.ts";
import type {
  ConceptResult,
  ConceptLook,
  ConceptStudioPort,
} from "../../../src/shared/ports.ts";

const madeUpPng = new Uint8Array(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR42mNgAAAAAgAB5Sfe/AAAAABJRU5ErkJggg==",
    "base64",
  ),
);

type Script = Exclude<ConceptResult, { readonly kind: "done" }>;

type Storage = {
  readonly runs: Map<string, Held>;
  readonly sent: ConceptRequest[];
};

type Held = { readonly requestSha256: string; look: ConceptLook };

export class FakeConceptStudio implements ConceptStudioPort {
  readonly capabilities = {
    studio: "fake-image-studio",
    estimateUsCents: { "1024x1024": 5, "1024x1536": 7, "1536x1024": 6 },
  } as const;
  readonly sent: ConceptRequest[];
  readonly calls: string[] = [];
  answer: Script | undefined;
  onSend: ((request: ConceptRequest) => void) | undefined;
  onReady: (() => void) | undefined;
  private readonly runs: Map<string, Held>;
  private gate:
    | { readonly reached: () => void; readonly released: Promise<void> }
    | undefined;

  constructor(
    answer?: Script,
    storage: Storage = { runs: new Map(), sent: [] },
  ) {
    this.answer = answer;
    this.runs = storage.runs;
    this.sent = storage.sent;
  }

  reopen(): FakeConceptStudio {
    return new FakeConceptStudio(this.answer, {
      runs: this.runs,
      sent: this.sent,
    });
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

  look(run: RunKey): Promise<ConceptLook> {
    this.calls.push(`look ${run.text}`);
    return Promise.resolve(
      this.runs.get(run.text)?.look ?? { kind: "not-sent" },
    );
  }

  async draw(
    request: ConceptRequest,
    signal: AbortSignal,
  ): Promise<ConceptResult> {
    this.calls.push(`draw ${request.run.text}`);
    const requestSha256 = requestSha256Of(request);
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
    if (this.answer?.kind === "refused" || this.answer?.kind === "not-sent")
      return this.answer;
    const held: Held = { requestSha256, look: { kind: "drawing" } };
    this.runs.set(request.run.text, held);
    this.sent.push(request);
    this.onSend?.(request);
    const gate = this.gate;
    this.gate = undefined;
    gate?.reached();
    await gate?.released;
    const { run, ...sent } = request;
    held.look = this.answer ?? {
      kind: "done",
      picture: this.pictureFor(run),
      sent,
      usage: { usCents: 6.4 },
    };
    return held.look;
  }

  private pictureFor(run: RunKey): Uint8Array {
    return new Uint8Array([
      ...madeUpPng,
      ...new TextEncoder().encode(run.text),
    ]);
  }
}
