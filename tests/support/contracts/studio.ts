import { describe, expect, test } from "bun:test";
import type { JobRequest, StudioPort } from "../../../src/shared/ports.ts";
import type { Job } from "../../../src/studio/rules.ts";

type StudioRunner = {
  readonly adapter: string;
  readonly make: (script: { readonly loseCreateReply: boolean }) => {
    readonly port: StudioPort;
    readonly advance: () => Promise<void>;
  };
  readonly maximumPolls: number;
};

function requestFor(label: string): JobRequest {
  return {
    requestKey: `contract-${label}-${crypto.randomUUID()}:preview`,
    sourceName: "made-up.md",
    sourceText: "# Made up\n",
    settings: {
      archetype: "audio-overview",
      packReferences: ["audio-overview@1"],
      profile: "draft",
      values: [],
    },
  };
}

export function studioContract(runner: StudioRunner): void {
  const { adapter, make } = runner;
  describe(`Studio Port contract: ${adapter}`, () => {
    test("a created Job is found by its request key, and an unknown key finds nothing", async () => {
      const { port } = make({ loseCreateReply: false });
      const request = requestFor("found");
      const created = await port.createJob(request);
      const found = await port.findJob(request.requestKey);
      expect(found?.key.text).toBe(created.key.text);
      expect(await port.findJob(requestFor("unknown").requestKey)).toBe(
        undefined,
      );
    });

    test("when the create reply is lost, findJob still finds the Job by its request key", async () => {
      const { port } = make({ loseCreateReply: true });
      const request = requestFor("lost");
      const reply = await port.createJob(request).then(
        (job) => job.requestKey,
        (error: unknown) => String(error),
      );
      const found = await port.findJob(request.requestKey);
      expect({ reply: typeof reply, found: found?.requestKey }).toEqual({
        reply: "string",
        found: request.requestKey,
      });
    });

    test("activeJobs includes a Job created a moment ago", async () => {
      const { port } = make({ loseCreateReply: false });
      const request = requestFor("active");
      await port.createJob(request);
      const active = await port.activeJobs();
      expect(active.map((job) => job.requestKey)).toContain(request.requestKey);
    });

    test("a created Job ends completed with audio or failed with a reason, and leaves the active Jobs", async () => {
      const { port, advance } = make({ loseCreateReply: false });
      const request = requestFor("end");
      await port.createJob(request);
      let job: Job | undefined;
      for (let polls = 0; polls < runner.maximumPolls; polls += 1) {
        await advance();
        job = await port.findJob(request.requestKey);
        if (job?.state === "completed" || job?.state === "failed") break;
      }
      const ended =
        job?.state === "completed"
          ? job.audio.length > 0
          : job?.state === "failed";
      expect(ended).toBe(true);
      const active = await port.activeJobs();
      expect(active.map((item) => item.requestKey)).not.toContain(
        request.requestKey,
      );
      expect(port.capabilities.concurrentJobLimit).toBeGreaterThan(0);
    });
  });
}
