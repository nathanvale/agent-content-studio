import { describe, expect, test } from "bun:test";
import { RunKey } from "../../../src/artifact/rules.ts";
import type { ImageRequest } from "../../../src/concept/rules.ts";
import type { ImageLook, ImageStudioPort } from "../../../src/shared/ports.ts";
import { boundedWait } from "../bounded-wait.ts";
import { someText } from "../meme.ts";
import { yesForRequest as yesFor } from "../picture-program-setup.ts";

type DrawingImageStudioPort = ImageStudioPort & {
  readonly capabilities: Extract<
    ImageStudioPort["capabilities"],
    { readonly kind: "draw" }
  >;
};
type DrawingImageLook = ImageLook;

export type ProviderReply = "image" | "blocked" | "error" | "silence";

type BaseImageStudioRunner = {
  readonly adapter: string;
  readonly unknownKind: "not-sent" | "waiting";
  readonly make: () => {
    readonly port: ImageStudioPort;
    readonly reopen: () => ImageStudioPort;
    readonly prepareDone: (request: ImageRequest) => void;
    readonly cleanup?: () => void;
  };
};

type DrawingImageStudioRunner = {
  readonly adapter: string;
  readonly make: (reply: ProviderReply) => {
    readonly port: DrawingImageStudioPort;
    readonly reopen: () => DrawingImageStudioPort;
    readonly sentCount: () => number;
    readonly holdNextDraw: () => {
      readonly reached: Promise<void>;
      readonly release: () => void;
    };
    readonly cleanup?: () => void;
  };
};

const pngSignature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const never = new AbortController().signal;

function requestFor(caption = "Low tide, high hopes"): ImageRequest {
  const run = RunKey.parse(`run-${crypto.randomUUID()}`);
  if (!run.ok) throw new Error(run.cause);
  return {
    run: run.value,
    caption,
    prompt: "A made-up crab holds a tiny umbrella",
    size: "1024x1536",
    quality: "medium",
    references: [],
  };
}

export function imageStudioBaseContract(runner: BaseImageStudioRunner): void {
  const { adapter, unknownKind, make } = runner;
  describe(`Studio Port contract, shared image shape: ${adapter}`, () => {
    test(`an unknown Run answers ${unknownKind}`, async () => {
      const { port, cleanup } = make();
      try {
        const looked = await port.look(requestFor().run);
        expect(looked.kind).toBe(unknownKind);
      } finally {
        cleanup?.();
      }
    });

    test("a done picture is a PNG and gives the same answer on a later look and after reopening", async () => {
      const { port, reopen, prepareDone, cleanup } = make();
      try {
        const request = requestFor();
        prepareDone(request);
        const answer = await port.draw(request, yesFor(request), never);
        if (answer.kind !== "done") throw new Error(`Got ${answer.kind}.`);
        expect([...answer.image.slice(0, 8)]).toEqual(pngSignature);
        expect<unknown>(await port.look(request.run)).toEqual(answer);
        const later = reopen();
        expect(later).not.toBe(port);
        expect<unknown>(await later.look(request.run)).toEqual(answer);
        expect<unknown>(
          await later.draw(request, yesFor(request), never),
        ).toEqual(answer);
      } finally {
        cleanup?.();
      }
    });

    test("a stop before anything happens leaves the Run unmade", async () => {
      const { port, cleanup } = make();
      try {
        const request = requestFor();
        const stopped = await port.draw(
          request,
          yesFor(request),
          AbortSignal.abort(),
        );
        expect(stopped.kind).toBe(unknownKind);
        expect((await port.look(request.run)).kind).toBe(unknownKind);
      } finally {
        cleanup?.();
      }
    });

    test("remove answers missing or left for an unknown Run", async () => {
      const { port, cleanup } = make();
      try {
        const removed = await port.remove(requestFor().run);
        if (port.capabilities.kind === "hand-in") {
          expect(removed.kind).toBe("left");
        } else {
          expect(removed).toEqual({ kind: "missing" });
        }
      } finally {
        cleanup?.();
      }
    });
  });
}

export function drawingImageStudioContract(
  runner: DrawingImageStudioRunner,
): void {
  const { adapter, make } = runner;
  describe(`Studio Port contract, drawing image shape: ${adapter}`, () => {
    test("a drawn picture carries what was sent and its cost, and is never sent twice", async () => {
      const { port, sentCount, cleanup } = make("image");
      try {
        const request = requestFor();
        const drawn = await port.draw(request, yesFor(request), never);
        if (drawn.kind !== "done" || drawn.form !== "drawn")
          throw new Error(`Got ${drawn.kind}.`);
        expect([...drawn.image.slice(0, 8)]).toEqual(pngSignature);
        expect(drawn.sent).toEqual({
          caption: request.caption,
          prompt: request.prompt,
          size: request.size,
          quality: request.quality,
          references: [],
        });
        expect(drawn.usage.usCents).toBeGreaterThan(0);
        expect(port.capabilities.estimateUsCents[request.size]).toBeGreaterThan(
          0,
        );
        expect(await port.look(request.run)).toEqual(drawn);
        expect(await port.draw(request, yesFor(request), never)).toEqual(drawn);
        expect(sentCount()).toBe(1);
      } finally {
        cleanup?.();
      }
    });

    const unhappy: readonly (readonly [ProviderReply, object])[] = [
      ["blocked", { kind: "blocked" }],
      ["error", { kind: "failed", sent: true }],
      ["silence", { kind: "in-doubt", sent: true, paid: "unknown" }],
    ];
    test.each(unhappy)(
      "a provider reply of %s stands on every later look, and is never sent again",
      async (reply, expected) => {
        const { port, sentCount, cleanup } = make(reply);
        try {
          const request = requestFor();
          const answer = await port.draw(request, yesFor(request), never);
          expect(answer).toMatchObject(expected);
          expect<unknown>(await port.look(request.run)).toEqual(answer);
          expect(await port.draw(request, yesFor(request), never)).toEqual(
            answer,
          );
          expect(sentCount()).toBe(1);
        } finally {
          cleanup?.();
        }
      },
    );

    test.each(["image", ...unhappy.map(([reply]) => reply)] as const)(
      "a Run answered with %s is remembered by an Adapter opened anew over the same storage, and is never sent again",
      async (reply) => {
        const { port, reopen, sentCount, cleanup } = make(reply);
        try {
          const request = requestFor();
          const answer = await port.draw(request, yesFor(request), never);
          const later = reopen();
          expect(later).not.toBe(port);
          expect<unknown>(await later.look(request.run)).toEqual(answer);
          expect(await later.draw(request, yesFor(request), never)).toEqual(
            answer,
          );
          expect(sentCount()).toBe(1);
        } finally {
          cleanup?.();
        }
      },
    );

    async function assertLiveLook(reopened: boolean): Promise<void> {
      const { port, reopen, holdNextDraw, cleanup } = make("image");
      try {
        const request = requestFor();
        const held = holdNextDraw();
        const drawing = port.draw(request, yesFor(request), never);
        await boundedWait([held.reached], {
          limitMilliseconds: 5000,
          what: "the picture to be sent",
        });
        const reader = reopened ? reopen() : port;
        if (reopened) expect(reader).not.toBe(port);
        const during: DrawingImageLook = await reader.look(request.run);
        held.release();
        expect(during).toEqual({ kind: "drawing" });
        expect((await drawing).kind).toBe("done");
      } finally {
        cleanup?.();
      }
    }

    test("looking at a run while it is drawn says drawing", () =>
      assertLiveLook(false));

    test("an Adapter opened anew over the same storage says drawing for a live Run", () =>
      assertLiveLook(true));

    test("while one Run is drawn, a second Run is refused with a cause and a repair and sends nothing, and goes through once the first is done", async () => {
      const { port, sentCount, holdNextDraw, cleanup } = make("image");
      try {
        const first = requestFor("First tide");
        const second = requestFor("Second tide");
        const held = holdNextDraw();
        const drawingFirst = port.draw(first, yesFor(first), never);
        await boundedWait([held.reached], {
          limitMilliseconds: 5000,
          what: "the first picture to be sent",
        });
        const refusedSecond = await port.draw(second, yesFor(second), never);
        expect<unknown>(refusedSecond).toEqual({
          kind: "refused",
          cause: someText,
          repair: someText,
        });
        expect(sentCount()).toBe(1);
        held.release();
        expect((await drawingFirst).kind).toBe("done");
        const drawnSecond = await port.draw(second, yesFor(second), never);
        expect(drawnSecond.kind).toBe("done");
        expect(sentCount()).toBe(2);
      } finally {
        cleanup?.();
      }
    });

    test("a used run given a different request is refused with a repair, sends nothing and keeps its picture", async () => {
      const { port, sentCount, cleanup } = make("image");
      try {
        const request = requestFor();
        const drawn = await port.draw(request, yesFor(request), never);
        const other = { ...request, caption: "High tide" };
        expect<unknown>(await port.draw(other, yesFor(other), never)).toEqual({
          kind: "refused",
          cause: someText,
          repair: someText,
        });
        expect<unknown>(await port.look(request.run)).toEqual(drawn);
        expect(sentCount()).toBe(1);
      } finally {
        cleanup?.();
      }
    });

    test("a stop before sending sends nothing", async () => {
      const { port, sentCount, cleanup } = make("image");
      try {
        const request = requestFor();
        expect(
          await port.draw(request, yesFor(request), AbortSignal.abort()),
        ).toEqual({
          kind: "not-sent",
        });
        expect(sentCount()).toBe(0);
      } finally {
        cleanup?.();
      }
    });

    test("remove clears a drawn Run, is safe to repeat, and answers busy while drawing", async () => {
      const { port, reopen, holdNextDraw, cleanup } = make("image");
      try {
        const first = requestFor("First clear");
        const drawn = await port.draw(first, yesFor(first), never);
        expect(drawn.kind).toBe("done");
        expect(await port.remove(first.run)).toEqual({
          kind: "cleared",
          left: [],
        });
        expect(await reopen().look(first.run)).toEqual({ kind: "not-sent" });
        expect(await port.remove(first.run)).toEqual({ kind: "missing" });

        const second = requestFor("Busy draw");
        const held = holdNextDraw();
        const drawing = port.draw(second, yesFor(second), never);
        await boundedWait([held.reached], {
          limitMilliseconds: 5000,
          what: "the picture to be sent",
        });
        const busy = await reopen().remove(second.run);
        expect(busy.kind).toBe("busy");
        held.release();
        expect((await drawing).kind).toBe("done");
      } finally {
        cleanup?.();
      }
    });
  });
}
