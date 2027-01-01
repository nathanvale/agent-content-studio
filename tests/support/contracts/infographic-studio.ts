import { describe, expect, test } from "bun:test";
import { RunKey } from "../../../src/artifact/rules.ts";
import type {
  InfographicStudioPlan,
  InfographicSettings,
  NoteRequest,
  OutlineRequest,
} from "../../../src/infographic/rules.ts";
import type {
  ImageYes,
  InfographicAnswer,
  InfographicStudioPort,
  NoteInfographicStudio,
  OutlineInfographicStudio,
} from "../../../src/shared/ports.ts";
import { parsePictureBytes } from "../../../src/shared/picture-bytes.ts";

type InfographicStudioRunner = {
  readonly adapter: string;
  readonly findsLostPictures: boolean;
  readonly lostLook?: "not-sent" | "in-doubt";
  readonly yesFor?: (run: RunKey, plan: InfographicStudioPlan) => ImageYes;
} & (
  | { readonly takes: "note"; readonly make: () => NoteInfographicStudio }
  | {
      readonly takes: "outline";
      readonly make: (answer: "picture" | "lost") => OutlineInfographicStudio;
    }
);

const keyMessage = "Low tide is the best time to look for crabs.";

function runKeyOf(text: string): RunKey {
  const parsed = RunKey.parse(text);
  if (!parsed.ok) throw new Error(parsed.cause);
  return parsed.value;
}

const plainSettings: InfographicSettings = {
  shape: "tall",
  detail: "standard",
  style: null,
};

function noteRequest(settings: InfographicSettings): NoteRequest {
  return {
    ...settings,
    source: { name: "tides.md", text: "# Tides\n\nLook at low tide.\n" },
    keyMessage,
    focus: null,
  };
}

function outlineRequest(settings: InfographicSettings): OutlineRequest {
  return {
    ...settings,
    keyMessage,
    takeaways: [{ words: "Look under rocks", picture: "a crab under a rock" }],
    layout: "one column, top to bottom",
  };
}

export function infographicStudioContract(
  runner: InfographicStudioRunner,
): void {
  const { adapter } = runner;
  const yesFor =
    runner.yesFor ?? (() => ({ sha256: "0".repeat(64), planText: "{}" }));
  const opened = (
    answer: "picture" | "lost" = "picture",
  ): {
    readonly port: InfographicStudioPort;
    readonly plan: (settings: InfographicSettings) => InfographicStudioPlan;
    readonly draw: (run: RunKey) => Promise<InfographicAnswer>;
  } => {
    if (runner.takes === "note") {
      const port = runner.make();
      const { signal } = new AbortController();
      return {
        port,
        plan: (settings) => port.plan(noteRequest(settings)),
        draw: (run) => {
          const request = noteRequest(plainSettings);
          const yes = yesFor(run, port.plan(request));
          return port.draw(run, request, yes, signal);
        },
      };
    }
    const port = runner.make(answer);
    const { signal } = new AbortController();
    return {
      port,
      plan: (settings) => port.plan(outlineRequest(settings)),
      draw: (run) => {
        const request = outlineRequest(plainSettings);
        const yes = yesFor(run, port.plan(request));
        return port.draw(run, request, yes, signal);
      },
    };
  };

  describe(`infographic Studio Port contract: ${adapter}`, () => {
    test("it names itself, the request it takes and whether it is real", () => {
      const { port } = opened();
      expect(port.takes).toBe(runner.takes);
      expect(port.studio.trim()).not.toBe("");
      expect(["real", "fake"]).toContain(port.madeBy);
    });

    test("it plans a plain request, says what it gets, and gives the same plan again", () => {
      const { plan } = opened();
      const first = plan(plainSettings);
      if (first.kind !== "planned") throw new Error(`Got ${first.kind}.`);
      expect(first.gets.trim()).not.toBe("");
      expect(first.usCents).not.toBe(0);
      for (const { what, deleteAt } of first.copies) {
        expect(what.trim()).not.toBe("");
        expect(deleteAt?.trim()).not.toBe("");
      }
      expect(plan(plainSettings)).toEqual(first);
    });

    test("it plans each style it lists", () => {
      const { port, plan } = opened();
      expect(
        port.styles.map((style) => plan({ ...plainSettings, style }).kind),
      ).toEqual(port.styles.map(() => "planned"));
    });

    test("it says a Run it never received was not sent", async () => {
      const { port, draw } = opened();
      await draw(runKeyOf("first-run"));
      expect(await port.look(runKeyOf("second-run"))).toEqual({
        kind: "not-sent",
      });
    });

    test("it draws a whole picture, with a cost only where the plan had one", async () => {
      const { plan, draw } = opened();
      const planned = plan(plainSettings);
      const drawn = await draw(runKeyOf("first-run"));
      if (planned.kind !== "planned" || drawn.kind !== "done")
        throw new Error(`Got ${planned.kind} and ${drawn.kind}.`);
      expect(parsePictureBytes(drawn.image).ok).toBe(true);
      expect(drawn.usage === null).toBe(planned.usCents === null);
    });

    test(`it ${runner.findsLostPictures ? "finds" : "cannot find"} a picture again after its answer is lost`, async () => {
      const { port, draw } = opened("lost");
      const run = runKeyOf("first-run");
      const drawn = await draw(run);
      const look = await port.look(run);
      if (runner.findsLostPictures) {
        expect(look.kind).toBe("done");
        if (drawn.kind === "done") expect(look).toEqual(drawn);
      } else {
        expect(look.kind).toBe(runner.lostLook ?? "not-sent");
      }
    });
  });
}
