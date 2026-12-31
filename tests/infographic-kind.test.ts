import { expect, test } from "bun:test";
import { ArtifactKey, artifactKinds, RunKey } from "../src/artifact/rules.ts";
import { outlineStudio } from "./support/infographic.ts";
import { setTestSpendingCap } from "./support/meme.ts";

test("an infographic never becomes an Episode, and its plan says it is kept exactly as it is", async () => {
  const studio = outlineStudio();
  await setTestSpendingCap(studio.stateRoot);
  await studio.run(await studio.yes());
  const run = RunKey.parse("run-test-1");
  if (!run.ok) throw new Error(run.cause);
  const key = ArtifactKey.forRun(run.value);
  for (const command of [
    ["episode", "publish", "plan", key.text, "--feed", "test"],
    ["episode", "publish", key.text, "--feed", "test"],
  ])
    expect((await studio.run(command)).message).toContain(
      "only an audio Artifact becomes an Episode",
    );
  expect(studio.fakes.publish.published).toEqual([]);
  expect(artifactKinds.infographic.plan.finalText(key)).toContain(
    "becomes final exactly as it is, with nothing sent to a Studio",
  );
});
