import { describe, expect, test } from "bun:test";
import { FakeStudio } from "./support/fakes/studio.ts";
import { skeleton } from "./support/skeleton.ts";

describe("on fakes, a Markdown Source becomes an Episode in the test Feed", () => {
  test("AC-01: make, then promote, then publish --feed test succeed, and state report shows the Episode", async () => {
    const studio = skeleton();
    const made = await studio.run([
      "artifact",
      "make",
      "--source",
      studio.note,
      "--run",
      "run-ac-01",
    ]);
    expect(made).toMatchObject({
      causeCode: "SUCCESS_COMPLETED",
      exitCode: 0,
      data: { artifact: "art-run-ac-01", stage: "preview" },
    });
    const promoted = await studio.run(["artifact", "promote", "art-run-ac-01"]);
    expect(promoted).toMatchObject({
      causeCode: "SUCCESS_COMPLETED",
      data: { artifact: "art-run-ac-01", stage: "final" },
    });
    const published = await studio.run([
      "episode",
      "publish",
      "art-run-ac-01",
      "--feed",
      "test",
    ]);
    expect(published).toMatchObject({
      causeCode: "SUCCESS_COMPLETED",
      data: { feed: "test", guidIsPermaLink: false },
    });
    const guid: unknown = Reflect.get(Object(published.data), "guid");
    expect(String(guid)).toMatch(
      /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    const report = await studio.run(["state", "report"]);
    expect(report).toMatchObject({
      causeCode: "SUCCESS_UNCHANGED",
      data: {
        unfinished: [],
        artifacts: [{ artifact: "art-run-ac-01", stage: "final" }],
        episodes: [
          {
            artifact: "art-run-ac-01",
            feed: "test",
            guid,
            stage: "published",
          },
        ],
      },
    });
    expect({
      jobs: studio.fakes.studio.created.map((request) => [
        request.requestKey,
        request.settings.profile,
      ]),
      keepPuts: studio.fakes.keep.puts.map((pack) =>
        pack.files.map((file) => file.path),
      ),
      releases: studio.fakes.publish.releases.map((release) => [
        release.feed.text,
        release.guid.text,
        release.title,
      ]),
    }).toEqual({
      jobs: [
        ["run-ac-01:preview", "draft"],
        ["art-run-ac-01:final", null],
      ],
      keepPuts: [
        [
          "bagit.txt",
          "data/audio.m4a",
          "data/provenance.json",
          "data/source.md",
          "manifest-sha256.txt",
        ],
      ],
      releases: [["test", String(guid), "note"]],
    });
  });

  test("publishing the same final Artifact to the same Feed again keeps its guid and Promote refuses a final Artifact", async () => {
    const studio = skeleton();
    await studio.run([
      "artifact",
      "make",
      "--source",
      studio.note,
      "--run",
      "run-again",
    ]);
    await studio.run(["artifact", "promote", "art-run-again"]);
    const first = await studio.run([
      "episode",
      "publish",
      "art-run-again",
      "--feed",
      "test",
    ]);
    const second = await studio.run([
      "episode",
      "publish",
      "art-run-again",
      "--feed",
      "test",
    ]);
    expect(Reflect.get(Object(second.data), "guid")).toBe(
      Reflect.get(Object(first.data), "guid"),
    );
    expect(
      await studio.run(["artifact", "promote", "art-run-again"]),
    ).toMatchObject({
      causeCode: "DOMAIN_ARTIFACT_NOT_PREVIEW",
      exitCode: 3,
      repairAction:
        "Publish it with episode publish, or make a new Preview with artifact make.",
    });
  });
});

describe("a Studio Job outlives the Run that started it", () => {
  test("AC-03: a crash after the Job is created and before it is recorded resumes that Job, and no second Job is created", async () => {
    const studio = skeleton({
      studio: new FakeStudio({ loseCreateReplies: 1 }),
    });
    const crashed = await studio.run([
      "artifact",
      "make",
      "--source",
      studio.note,
      "--run",
      "run-crash",
    ]);
    expect(crashed).toMatchObject({
      causeCode: "DOMAIN_CHANGE_UNCONFIRMED",
      outcome: "failed",
      transactionState: "unknown",
      handoff: { owner: "human" },
    });
    expect(await studio.run(["state", "report"])).toMatchObject({
      data: {
        unfinished: [
          {
            command: "agent-content-studio.artifact-make",
            facts: { run: "run-crash" },
          },
        ],
      },
    });
    const resumed = await studio.run([
      "artifact",
      "make",
      "--source",
      studio.note,
      "--run",
      "run-crash",
    ]);
    expect(resumed).toMatchObject({
      causeCode: "SUCCESS_COMPLETED",
      data: { artifact: "art-run-crash" },
    });
    expect(resumed.superseded?.length).toBe(1);
    expect(studio.fakes.studio.created.length).toBe(1);
    expect(await studio.run(["state", "report"])).toMatchObject({
      data: { unfinished: [] },
    });
  });

  test("a Job still running at the timeout stays recorded, and the same Run resumes its wait without a second Job", async () => {
    const studio = skeleton({ studio: new FakeStudio({ pollsToComplete: 5 }) });
    const waiting = await studio.run([
      "artifact",
      "make",
      "--source",
      studio.note,
      "--run",
      "run-slow",
      "--timeout",
      "2",
    ]);
    expect(waiting).toMatchObject({
      causeCode: "DOMAIN_JOB_PENDING",
      transactionState: "partially-completed",
      effects: { completed: ["job.start"], remaining: ["record.preview"] },
    });
    const finished = await studio.run([
      "artifact",
      "make",
      "--source",
      studio.note,
      "--run",
      "run-slow",
    ]);
    expect(finished).toMatchObject({ causeCode: "SUCCESS_COMPLETED" });
    expect(studio.fakes.studio.created.length).toBe(1);
  });

  test("a Job that ends failed is reported with a handoff that names a new Run", async () => {
    const studio = skeleton({
      studio: new FakeStudio({ failWith: "The Studio refused the Source." }),
    });
    expect(
      await studio.run(["artifact", "make", "--source", studio.note]),
    ).toMatchObject({
      causeCode: "DOMAIN_JOB_FAILED",
      repairAction:
        "Run state report to see the failed Job, then start a new Run: run artifact make again without --run.",
    });
  });

  test("AC-04: a fourth concurrent Job is refused with a repair, and a third is not", async () => {
    const full = new FakeStudio();
    full.runElsewhere(3);
    const refused = skeleton({ studio: full });
    expect(
      await refused.run(["artifact", "make", "--source", refused.note]),
    ).toMatchObject({
      causeCode: "DOMAIN_JOB_LIMIT_REACHED",
      exitCode: 3,
      repairAction:
        "Wait for a running Job to finish (state report lists them), then run this command again.",
    });
    expect(full.created.length).toBe(0);
    const room = new FakeStudio();
    room.runElsewhere(2);
    const allowed = skeleton({ studio: room });
    expect(
      await allowed.run(["artifact", "make", "--source", allowed.note]),
    ).toMatchObject({ causeCode: "SUCCESS_COMPLETED" });
    expect(room.created.length).toBe(1);
  });
});
