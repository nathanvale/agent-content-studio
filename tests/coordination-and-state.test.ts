import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { boundedWait } from "./support/bounded-wait.ts";
import { FakeStudio } from "./support/fakes/studio.ts";
import { makePreview, skeleton } from "./support/skeleton.ts";

describe("the Studio Job limit holds across Artifacts", () => {
  test("two makes on different Runs at the limit create only one new Job", async () => {
    const full = new FakeStudio();
    full.runElsewhere(2);
    const held = full.holdNextCreate();
    const studio = skeleton({ studio: full });
    const make = (run: string) =>
      studio.run(["artifact", "make", "--source", studio.note, "--run", run]);
    const first = make("run-first");
    await boundedWait([held.reached], {
      limitMilliseconds: 5000,
      what: "the first make to reach createJob",
    });
    const second = await make("run-second");
    held.release();
    expect([(await first).causeCode, second.causeCode]).toEqual([
      "SUCCESS_COMPLETED",
      "DOMAIN_CHANGE_HELD",
    ]);
    expect(full.created.length).toBe(1);
  });
});

describe("unreadable records are refused, never overwritten", () => {
  test("an unreadable Job record refuses the resume and keeps its bytes", async () => {
    const studio = skeleton({
      studio: new FakeStudio({ ticksToComplete: 5 }),
    });
    const argv = [
      "artifact",
      "make",
      "--source",
      studio.note,
      "--run",
      "run-torn",
    ];
    await studio.run([...argv, "--timeout", "2"]);
    const record = join(
      studio.stateRoot,
      "catalogue",
      "jobs",
      "run-torn.preview.json",
    );
    writeFileSync(record, "{ torn");
    expect(await studio.run(argv)).toMatchObject({
      causeCode: "DOMAIN_STATE_UNREADABLE",
      transactionState: "unchanged",
    });
    expect(readFileSync(record, "utf8")).toBe("{ torn");
    expect(studio.fakes.studio.created.length).toBe(1);
  });

  test("an unreadable guid record refuses publish as a value, and nothing is published", async () => {
    const studio = skeleton();
    const key = await makePreview(studio, "run-guid");
    await studio.run(["artifact", "promote", key]);
    const folder = join(studio.stateRoot, "catalogue", "episodes", "test");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, `${key}.guid.json`), "{ torn");
    expect(
      await studio.run(["episode", "publish", key, "--feed", "test"]),
    ).toMatchObject({
      causeCode: "DOMAIN_STATE_UNREADABLE",
      transactionState: "unchanged",
    });
    expect(studio.fakes.publish.published.length).toBe(0);
  });
});

describe("publish uploads an Episode once", () => {
  test("publishing a published Episode again finds it and uploads nothing", async () => {
    const studio = skeleton();
    const key = await makePreview(studio, "run-once");
    await studio.run(["artifact", "promote", key]);
    const argv = ["episode", "publish", key, "--feed", "test"];
    await studio.run(argv);
    expect(await studio.run(argv)).toMatchObject({
      causeCode: "SUCCESS_COMPLETED",
    });
    expect(studio.fakes.publish.published.length).toBe(1);
  });

  test("an audio address with a query string is refused and never recorded or printed", async () => {
    const studio = skeleton({
      publishScript: {
        answerAddress: "https://origin.example/test/a.m4a?token=made-up",
      },
    });
    const key = await makePreview(studio, "run-query");
    await studio.run(["artifact", "promote", key]);
    const published = await studio.run([
      "episode",
      "publish",
      key,
      "--feed",
      "test",
    ]);
    expect(published).toMatchObject({
      causeCode: "DOMAIN_CHANGE_UNCONFIRMED",
    });
    expect(published.message).toContain("query string or user info");
    expect(await studio.run(["state", "report"])).toMatchObject({
      data: { episodes: [] },
    });
    expect(
      studio.outputs.filter((output) => output.includes("token=made-up")),
    ).toEqual([]);
  });
});

describe("repairs name a command that works", () => {
  test("a pending make names its Run key in the message and the repair", async () => {
    const studio = skeleton({
      studio: new FakeStudio({ ticksToComplete: 5 }),
    });
    const waiting = await studio.run([
      "artifact",
      "make",
      "--source",
      studio.note,
      "--run",
      "run-named",
      "--timeout",
      "2",
    ]);
    expect(waiting.message).toContain("--run run-named");
    expect(waiting.repairAction).toContain("--run <key>");
  });

  test("a failed promote Job points to a new Preview, not a new make of the same Run", async () => {
    const studio = skeleton();
    const key = await makePreview(studio, "run-retry");
    studio.fakes.studio.failWith = "The Studio refused the Source.";
    const failed = await studio.run(["artifact", "promote", key]);
    expect(failed.repairAction).toContain("make a new Preview in a new Run");
  });
});
