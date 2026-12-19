import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { uuidFrom } from "../src/commands/uuid.ts";
import { FakeKeep } from "./support/fakes/keep.ts";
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
      keepPuts: studio.fakes.keep.puts.map((copy) =>
        copy.files.map((entry) => entry.path),
      ),
      published: studio.fakes.publish.published.map((episode) => [
        episode.feed.text,
        episode.guid.text,
        episode.title,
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
      published: [["test", String(guid), "note"]],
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
    const studio = skeleton({ studio: new FakeStudio({ ticksToComplete: 5 }) });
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

async function preview(
  studio: ReturnType<typeof skeleton>,
  run: string,
): Promise<string> {
  const made = await studio.run([
    "artifact",
    "make",
    "--source",
    studio.note,
    "--run",
    run,
  ]);
  expect(made).toMatchObject({ causeCode: "SUCCESS_COMPLETED" });
  return `art-${run}`;
}

describe("a final Artifact never changes", () => {
  test("make, promote, then make with the same --run is refused, and the Artifact stays final with no new Job", async () => {
    const studio = skeleton();
    const key = await preview(studio, "run-final");
    await studio.run(["artifact", "promote", key]);
    const again = await studio.run([
      "artifact",
      "make",
      "--source",
      studio.note,
      "--run",
      "run-final",
    ]);
    expect(again).toMatchObject({
      causeCode: "DOMAIN_ARTIFACT_NOT_PREVIEW",
      exitCode: 3,
    });
    expect(await studio.run(["state", "report"])).toMatchObject({
      data: { artifacts: [{ artifact: key, stage: "final" }] },
    });
    expect(studio.fakes.studio.created.length).toBe(2);
  });
});

describe("one Episode keeps one guid", () => {
  test("two publishes of the same Artifact at once mint one guid between them", async () => {
    let letGo = () => {};
    const held = new Promise<void>((resolve) => {
      letGo = resolve;
    });
    const studio = skeleton({
      credentialsScript: { holdLease: { at: 1, until: held } },
    });
    const key = await preview(studio, "run-race");
    await studio.run(["artifact", "promote", key]);
    const argv = ["episode", "publish", key, "--feed", "test"];
    const second = studio.run(argv);
    const first = await studio.run(argv);
    letGo();
    const results = [first, await second];
    const guids = results.map((result) =>
      String(Reflect.get(Object(result.data), "guid")),
    );
    expect(results.map((result) => result.causeCode)).toEqual([
      "SUCCESS_COMPLETED",
      "SUCCESS_COMPLETED",
    ]);
    expect(new Set(guids).size).toBe(1);
    expect(
      new Set(
        studio.fakes.publish.published.map((episode) => episode.guid.text),
      ),
    ).toEqual(new Set(guids));
  });

  test("a Credential gone between the check and the publish leaves the guid recorded and the change partial", async () => {
    const studio = skeleton({ credentialsScript: { forgetAfterLeases: 1 } });
    const key = await preview(studio, "run-gone");
    await studio.run(["artifact", "promote", key]);
    expect(
      await studio.run(["episode", "publish", key, "--feed", "test"]),
    ).toMatchObject({
      causeCode: "DOMAIN_CHANGE_PARTIAL",
      transactionState: "partially-completed",
      effects: { completed: ["episode.guid"], remaining: ["feed.publish"] },
    });
    expect(studio.fakes.publish.published.length).toBe(0);
  });
});

describe("promote reaches each Studio ending", () => {
  test("a full Studio refuses promote with the Job limit and creates no Job", async () => {
    const studio = skeleton();
    const key = await preview(studio, "run-limit");
    studio.fakes.studio.runElsewhere(3);
    expect(await studio.run(["artifact", "promote", key])).toMatchObject({
      causeCode: "DOMAIN_JOB_LIMIT_REACHED",
      transactionState: "unchanged",
    });
    expect(studio.fakes.studio.created.length).toBe(1);
  });

  test("a promote Job still running at the timeout is pending, and the next promote resumes it", async () => {
    const studio = skeleton({
      studio: new FakeStudio({ ticksToComplete: 5 }),
    });
    const key = await preview(studio, "run-wait");
    expect(
      await studio.run(["artifact", "promote", key, "--timeout", "2"]),
    ).toMatchObject({
      causeCode: "DOMAIN_JOB_PENDING",
      effects: { completed: ["job.start"] },
    });
    expect(await studio.run(["artifact", "promote", key])).toMatchObject({
      causeCode: "SUCCESS_COMPLETED",
    });
    expect(studio.fakes.studio.created.length).toBe(2);
  });

  test("a failed promote Job is reported as failed, and the Artifact stays a Preview", async () => {
    const studio = skeleton();
    const key = await preview(studio, "run-fail");
    studio.fakes.studio.failWith = "The Studio refused the Source.";
    expect(await studio.run(["artifact", "promote", key])).toMatchObject({
      causeCode: "DOMAIN_JOB_FAILED",
    });
    expect(await studio.run(["state", "report"])).toMatchObject({
      data: { artifacts: [{ artifact: key, stage: "preview" }] },
    });
  });

  test("a lost create reply leaves promote unconfirmed, and the rerun resumes the same Job", async () => {
    const studio = skeleton();
    const key = await preview(studio, "run-lost");
    studio.fakes.studio.loseCreateReplies = 1;
    expect(await studio.run(["artifact", "promote", key])).toMatchObject({
      causeCode: "DOMAIN_CHANGE_UNCONFIRMED",
      transactionState: "unknown",
    });
    expect(await studio.run(["artifact", "promote", key])).toMatchObject({
      causeCode: "SUCCESS_COMPLETED",
    });
    expect(studio.fakes.studio.created.length).toBe(2);
  });

  test("a rate-limited Studio leaves promote unconfirmed, and the rerun creates the Job once", async () => {
    const studio = skeleton();
    const key = await preview(studio, "run-busy");
    studio.fakes.studio.rateLimitCreates = 1;
    expect(await studio.run(["artifact", "promote", key])).toMatchObject({
      causeCode: "DOMAIN_CHANGE_UNCONFIRMED",
    });
    expect(await studio.run(["artifact", "promote", key])).toMatchObject({
      causeCode: "SUCCESS_COMPLETED",
    });
    expect(studio.fakes.studio.created.length).toBe(2);
  });

  test("a rate-limited Keep Port leaves promote unconfirmed, not pending, and the rerun keeps one copy with no second Job", async () => {
    const studio = skeleton({ keep: new FakeKeep({ rateLimitPuts: 1 }) });
    const key = await preview(studio, "run-keep");
    expect(await studio.run(["artifact", "promote", key])).toMatchObject({
      causeCode: "DOMAIN_CHANGE_UNCONFIRMED",
      transactionState: "unknown",
    });
    expect(await studio.run(["artifact", "promote", key])).toMatchObject({
      causeCode: "SUCCESS_COMPLETED",
    });
    expect({
      jobs: studio.fakes.studio.created.length,
      kept: studio.fakes.keep.puts.length,
    }).toEqual({ jobs: 2, kept: 1 });
  });
});

describe("a resumed Run must use the Source its Job was made from", () => {
  test("a changed Source is refused on resume, and no second Job is created", async () => {
    const studio = skeleton({
      studio: new FakeStudio({ ticksToComplete: 5 }),
    });
    const argv = [
      "artifact",
      "make",
      "--source",
      studio.note,
      "--run",
      "run-edit",
    ];
    expect(await studio.run([...argv, "--timeout", "2"])).toMatchObject({
      causeCode: "DOMAIN_JOB_PENDING",
    });
    writeFileSync(studio.note, "# A made-up note\n\nA different idea.\n");
    expect(await studio.run(argv)).toMatchObject({
      causeCode: "DOMAIN_SOURCE_CHANGED",
      exitCode: 3,
      transactionState: "unchanged",
    });
    expect(studio.fakes.studio.created.length).toBe(1);
  });
});

describe("uuidFrom mints a version 7 UUID", () => {
  const cases = [
    { milliseconds: 0, random: 0x00, prefix: "00000000-0000" },
    { milliseconds: 1_700_000_000_000, random: 0xff, prefix: "018bcfe5-6800" },
    {
      milliseconds: 0xffff_ffff_ffff,
      random: 0x5a,
      prefix: "ffffffff-ffff",
    },
  ];
  test.each(cases)(
    "time $milliseconds with random byte $random",
    ({ milliseconds, random, prefix }) => {
      const uuid = uuidFrom(milliseconds, new Uint8Array(10).fill(random));
      const hex = uuid.replaceAll("-", "");
      expect({
        prefix: uuid.slice(0, 13),
        version: hex[12],
        variant: Number.parseInt(hex[16] ?? "0", 16) >> 2,
        shape:
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
            uuid,
          ),
      }).toEqual({ prefix, version: "7", variant: 0b10, shape: true });
    },
  );
});
