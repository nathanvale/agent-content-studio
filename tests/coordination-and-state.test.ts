import { describe, expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { builtInPacks } from "../src/commands/settings.ts";
import { uuidFrom } from "../src/commands/uuid.ts";
import { audioOverviewSettings, parsePack } from "../src/settings/rules.ts";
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

describe("stored state must match what it claims", () => {
  const artifactFile = (studio: ReturnType<typeof skeleton>, key: string) =>
    join(studio.stateRoot, "catalogue", "artifacts", key);

  test("a record stored under another Artifact's key is unreadable, not used", async () => {
    const studio = skeleton();
    const key = await makePreview(studio, "run-real");
    copyFileSync(
      artifactFile(studio, `${key}.json`),
      artifactFile(studio, "art-run-copied.json"),
    );
    expect(
      await studio.run(["artifact", "promote", "art-run-copied"]),
    ).toMatchObject({ causeCode: "DOMAIN_STATE_UNREADABLE" });
    expect(studio.fakes.studio.created.length).toBe(1);
  });

  test("a Pack version too large to be a safe integer makes the record unreadable", async () => {
    const studio = skeleton();
    const key = await makePreview(studio, "run-huge");
    const file = artifactFile(studio, `${key}.json`);
    writeFileSync(
      file,
      readFileSync(file, "utf8").replace(
        '"audio-overview@1"',
        `"audio-overview@${"9".repeat(400)}"`,
      ),
    );
    expect(
      await studio.run(["artifact", "promote", "plan", key]),
    ).toMatchObject({ causeCode: "DOMAIN_STATE_UNREADABLE" });
  });

  test("a Source snapshot whose hash differs from the Preview's is refused before any Job", async () => {
    const studio = skeleton();
    const key = await makePreview(studio, "run-snap");
    writeFileSync(
      artifactFile(studio, `${key}.source.md`),
      "# A different note\n",
    );
    const promoted = await studio.run(["artifact", "promote", key]);
    expect(promoted).toMatchObject({
      causeCode: "DOMAIN_STATE_UNREADABLE",
    });
    expect(promoted.message).toContain("SHA-256 differs");
    expect(studio.fakes.studio.created.length).toBe(1);
  });

  test("final audio whose hash differs from the final Artifact's is refused, and nothing is uploaded", async () => {
    const studio = skeleton();
    const key = await makePreview(studio, "run-swap");
    await studio.run(["artifact", "promote", key]);
    writeFileSync(artifactFile(studio, `${key}.final.audio`), "other bytes");
    expect(
      await studio.run(["episode", "publish", key, "--feed", "test"]),
    ).toMatchObject({ causeCode: "DOMAIN_STATE_UNREADABLE" });
    expect(studio.fakes.publish.published.length).toBe(0);
  });

  test("the publish Plan refuses an unreadable guid instead of planning a new one", async () => {
    const studio = skeleton();
    const key = await makePreview(studio, "run-plan-guid");
    await studio.run(["artifact", "promote", key]);
    const folder = join(studio.stateRoot, "catalogue", "episodes", "test");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, `${key}.guid.json`), "{ torn");
    expect(
      await studio.run(["episode", "publish", "plan", key, "--feed", "test"]),
    ).toMatchObject({ causeCode: "DOMAIN_STATE_UNREADABLE" });
  });

  test("a Feed that lists a different audio address than it answered leaves publish unconfirmed", async () => {
    const studio = skeleton({
      publishScript: { listedAddress: "https://origin.example/test/other.m4a" },
    });
    const key = await makePreview(studio, "run-moved");
    await studio.run(["artifact", "promote", key]);
    expect(
      await studio.run(["episode", "publish", key, "--feed", "test"]),
    ).toMatchObject({ causeCode: "DOMAIN_CHANGE_UNCONFIRMED" });
  });

  test("state report refuses a catalogue folder it cannot list", async () => {
    const studio = skeleton();
    mkdirSync(join(studio.stateRoot, "catalogue"), { recursive: true });
    writeFileSync(join(studio.stateRoot, "catalogue", "artifacts"), "");
    const report = await studio.run(["state", "report"]);
    expect(report).toMatchObject({ causeCode: "DOMAIN_STATE_UNREADABLE" });
    expect(report.message).toContain(
      "catalogue folder catalogue/artifacts under the state folder cannot be listed",
    );
  });
});

describe("a Studio Job stays bound to the Source and Settings that made it", () => {
  test("after a lost create reply, a resume with a changed Source is refused and the Job is not reused", async () => {
    const studio = skeleton({
      studio: new FakeStudio({ loseCreateReplies: 1 }),
    });
    const argv = [
      "artifact",
      "make",
      "--source",
      studio.note,
      "--run",
      "run-bound",
    ];
    expect(await studio.run(argv)).toMatchObject({
      causeCode: "DOMAIN_CHANGE_UNCONFIRMED",
    });
    writeFileSync(studio.note, "# A made-up note\n\nA different idea.\n");
    expect(await studio.run(argv)).toMatchObject({
      causeCode: "DOMAIN_SOURCE_CHANGED",
    });
  });

  test("a resumed promote whose resolved Settings changed is refused", async () => {
    const packs: unknown[] = [...builtInPacks];
    const studio = skeleton({
      studio: new FakeStudio({ ticksToComplete: 5 }),
      packs,
    });
    const key = await makePreview(studio, "run-pack");
    expect(
      await studio.run(["artifact", "promote", key, "--timeout", "2"]),
    ).toMatchObject({ causeCode: "DOMAIN_JOB_PENDING" });
    packs[0] = JSON.parse(
      JSON.stringify(builtInPacks[0]).replace('"default"', '"long"'),
    );
    expect(await studio.run(["artifact", "promote", key])).toMatchObject({
      causeCode: "DOMAIN_SETTINGS_CHANGED",
    });
  });

  test("a Job the Studio lists with no record in user state is refused, not reused or recorded", async () => {
    const studio = skeleton({
      studio: new FakeStudio({ ticksToComplete: 5 }),
    });
    const argv = [
      "artifact",
      "make",
      "--source",
      studio.note,
      "--run",
      "run-orphan",
    ];
    expect(await studio.run([...argv, "--timeout", "2"])).toMatchObject({
      causeCode: "DOMAIN_JOB_PENDING",
    });
    const record = join(
      studio.stateRoot,
      "catalogue",
      "jobs",
      "run-orphan.preview.json",
    );
    rmSync(record);
    expect(await studio.run(argv)).toMatchObject({
      causeCode: "DOMAIN_JOB_NOT_RECORDED",
      transactionState: "unchanged",
    });
    expect(existsSync(record)).toBe(false);
    expect(studio.fakes.studio.created.length).toBe(1);
  });

  test("the resume command quotes a Source path with a space", async () => {
    const studio = skeleton({
      studio: new FakeStudio({ ticksToComplete: 5 }),
    });
    const spaced = join(dirname(studio.note), "my note.md");
    copyFileSync(studio.note, spaced);
    const waiting = await studio.run([
      "artifact",
      "make",
      "--source",
      spaced,
      "--timeout",
      "2",
    ]);
    expect(waiting.message).toContain(`--source '${spaced}' --run`);
  });
});

describe("input contracts fail closed", () => {
  test.each([
    [2 ** 48, 10],
    [-1, 10],
    [Number.NaN, 10],
    [0, 9],
  ])("uuidFrom refuses time %p with %p random bytes", (time, bytes) => {
    expect(() => uuidFrom(time, new Uint8Array(bytes))).toThrow(RangeError);
  });

  test.each(["", "urn:another:pack-format:1"])(
    "a Pack with $schema %p is refused, and the built-in Pack is accepted",
    (schema) => {
      const pack: unknown = JSON.parse(
        JSON.stringify(builtInPacks[0]).replace(
          '"urn:agent-content-studio:pack-format:1"',
          JSON.stringify(schema),
        ),
      );
      expect(parsePack(pack, audioOverviewSettings)).toMatchObject({
        ok: false,
      });
      expect(parsePack(builtInPacks[0], audioOverviewSettings)).toMatchObject({
        ok: true,
      });
    },
  );
});
