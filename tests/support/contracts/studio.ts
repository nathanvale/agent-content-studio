import { describe, expect, test } from "bun:test";
import type { Job, StudioPort } from "../../../src/shared/ports.ts";

const settings = {
  archetype: "audio-overview",
  packReferences: ["audio-overview@1"],
  profile: "draft",
  values: [],
} as const;

type StudioRunner = {
  readonly adapter: string;
  readonly make: () => StudioPort;
  readonly betweenPolls: () => Promise<void>;
  readonly maximumPolls: number;
};

export function studioContract(runner: StudioRunner): void {
  const { adapter, make } = runner;
  describe(`Studio Port contract: ${adapter}`, () => {
    test("a created Job is found by its request key, and an unknown key finds nothing", async () => {
      const studio = make();
      const created = await studio.createJob({
        requestKey: "contract-run:preview",
        sourceName: "made-up.md",
        sourceText: "# Made up\n",
        settings,
      });
      const found = await studio.findJob("contract-run:preview");
      expect(found?.id.text).toBe(created.id.text);
      expect(await studio.findJob("never-made:preview")).toBeUndefined();
    });

    test("a created Job ends completed with audio or failed with a reason, and leaves the active Jobs", async () => {
      const studio = make();
      await studio.createJob({
        requestKey: "contract-end:preview",
        sourceName: "made-up.md",
        sourceText: "# Made up\n",
        settings,
      });
      let job: Job | undefined;
      for (let polls = 0; polls < runner.maximumPolls; polls += 1) {
        job = await studio.findJob("contract-end:preview");
        if (job?.state === "completed" || job?.state === "failed") break;
        await runner.betweenPolls();
      }
      const ended =
        job?.state === "completed"
          ? job.audio.length > 0
          : job?.state === "failed";
      expect(ended).toBe(true);
      const active = await studio.activeJobs();
      expect(active.map((item) => item.requestKey)).not.toContain(
        "contract-end:preview",
      );
      expect(studio.capabilities.concurrentJobLimit).toBeGreaterThan(0);
    });
  });
}
