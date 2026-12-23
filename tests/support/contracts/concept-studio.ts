import { describe, expect, test } from "bun:test";
import { RunKey } from "../../../src/artifact/rules.ts";
import type { ConceptRequest } from "../../../src/concept/rules.ts";
import type {
  ConceptLook,
  ConceptStudioPort,
} from "../../../src/shared/ports.ts";
import { boundedWait } from "../bounded-wait.ts";
import { someText } from "../concept.ts";

export type ProviderReply = "picture" | "blocked" | "error" | "silence";

type ConceptStudioRunner = {
  readonly adapter: string;
  readonly make: (reply: ProviderReply) => {
    readonly port: ConceptStudioPort;
    readonly reopen: () => ConceptStudioPort;
    readonly sentCount: () => number;
    readonly holdNextDraw: () => {
      readonly reached: Promise<void>;
      readonly release: () => void;
    };
  };
};

const pngSignature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const never = new AbortController().signal;

function requestFor(caption = "Low tide, high hopes"): ConceptRequest {
  const run = RunKey.parse(`run-${crypto.randomUUID()}`);
  if (!run.ok) throw new Error(run.cause);
  return {
    run: run.value,
    caption,
    prompt: "A made-up crab holds a tiny umbrella",
    size: "1024x1536",
    quality: "medium",
  };
}

export function conceptStudioContract(runner: ConceptStudioRunner): void {
  const { adapter, make } = runner;
  describe(`Studio Port contract, picture shape: ${adapter}`, () => {
    test("a run nobody asked for is not sent", async () => {
      const { port } = make("picture");
      expect(await port.look(requestFor().run)).toEqual({ kind: "not-sent" });
    });

    test("a drawn picture is a PNG with what was sent and its cost, looks the same later, and is never sent twice", async () => {
      const { port, sentCount } = make("picture");
      const request = requestFor();
      const drawn = await port.draw(request, never);
      if (drawn.kind !== "done") throw new Error(`Got ${drawn.kind}.`);
      expect([...drawn.picture.slice(0, 8)]).toEqual(pngSignature);
      expect(drawn.sent).toEqual({
        caption: request.caption,
        prompt: request.prompt,
        size: request.size,
        quality: request.quality,
      });
      expect(drawn.usage.usCents).toBeGreaterThan(0);
      expect(port.capabilities.estimateUsCents[request.size]).toBeGreaterThan(
        0,
      );
      expect(await port.look(request.run)).toEqual(drawn);
      expect(await port.draw(request, never)).toEqual(drawn);
      expect(sentCount()).toBe(1);
    });

    const unhappy: readonly (readonly [ProviderReply, object])[] = [
      ["blocked", { kind: "blocked" }],
      ["error", { kind: "failed", sent: true }],
      ["silence", { kind: "in-doubt", sent: true, paid: "unknown" }],
    ];
    test.each(unhappy)(
      "a provider reply of %s stands on every later look, and is never sent again",
      async (reply, expected) => {
        const { port, sentCount } = make(reply);
        const request = requestFor();
        const answer = await port.draw(request, never);
        expect(answer).toMatchObject(expected);
        expect<unknown>(await port.look(request.run)).toEqual(answer);
        expect(await port.draw(request, never)).toEqual(answer);
        expect(sentCount()).toBe(1);
      },
    );

    test.each(["picture", ...unhappy.map(([reply]) => reply)] as const)(
      "a Run answered with %s is remembered by an Adapter opened anew over the same storage, and is never sent again",
      async (reply) => {
        const { port, reopen, sentCount } = make(reply);
        const request = requestFor();
        const answer = await port.draw(request, never);
        const later = reopen();
        expect(later).not.toBe(port);
        expect<unknown>(await later.look(request.run)).toEqual(answer);
        expect(await later.draw(request, never)).toEqual(answer);
        expect(sentCount()).toBe(1);
      },
    );

    test("looking at a run while it is drawn says drawing", async () => {
      const { port, holdNextDraw } = make("picture");
      const request = requestFor();
      const held = holdNextDraw();
      const drawing = port.draw(request, never);
      await boundedWait([held.reached], {
        limitMilliseconds: 5000,
        what: "the picture to be sent",
      });
      const during: ConceptLook = await port.look(request.run);
      held.release();
      expect(during).toEqual({ kind: "drawing" });
      expect((await drawing).kind).toBe("done");
    });

    test("a used run given a different request is refused with a repair, sends nothing and keeps its picture", async () => {
      const { port, sentCount } = make("picture");
      const request = requestFor();
      const drawn = await port.draw(request, never);
      expect<unknown>(
        await port.draw({ ...request, caption: "High tide" }, never),
      ).toEqual({
        kind: "refused",
        cause: someText,
        repair: someText,
      });
      expect<unknown>(await port.look(request.run)).toEqual(drawn);
      expect(sentCount()).toBe(1);
    });

    test("a stop before sending sends nothing", async () => {
      const { port, sentCount } = make("picture");
      const request = requestFor();
      expect(await port.draw(request, AbortSignal.abort())).toEqual({
        kind: "not-sent",
      });
      expect(await port.look(request.run)).toEqual({ kind: "not-sent" });
      expect(sentCount()).toBe(0);
    });
  });
}
