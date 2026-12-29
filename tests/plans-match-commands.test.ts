import { describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { builtInPacks } from "../src/commands/settings.ts";
import { FakeStudio } from "./support/fakes/studio.ts";
import { makePicture, planPromoteMeme } from "./support/meme.ts";
import { makePreview, skeleton } from "./support/skeleton.ts";

const guidA = "urn:uuid:0190a1b2-c3d4-7e5f-8a6b-000000000011";
const guidB = "urn:uuid:0190a1b2-c3d4-7e5f-8a6b-000000000022";

function cataloguePath(
  studio: ReturnType<typeof skeleton>,
  ...segments: readonly string[]
): string {
  return join(studio.stateRoot, "catalogue", ...segments);
}

async function promotedArtifact(
  studio: ReturnType<typeof skeleton>,
  run: string,
): Promise<string> {
  const key = await makePreview(studio, run);
  const promoted = await studio.run(["artifact", "promote", key]);
  expect(promoted).toMatchObject({ causeCode: "SUCCESS_COMPLETED" });
  return key;
}

describe("C1: the publish Plan makes every local check publish makes", () => {
  const publishDamages: readonly {
    readonly label: string;
    readonly expectedCause: string;
    readonly damage: (studio: ReturnType<typeof skeleton>, key: string) => void;
  }[] = [
    {
      label: "audio missing",
      expectedCause: "DOMAIN_STATE_UNREADABLE",
      damage: (studio, key) => {
        rmSync(cataloguePath(studio, "artifacts", `${key}.final.audio`));
      },
    },
    {
      label: "audio changed",
      expectedCause: "DOMAIN_STATE_UNREADABLE",
      damage: (studio, key) => {
        writeFileSync(
          cataloguePath(studio, "artifacts", `${key}.final.audio`),
          "altered bytes",
        );
      },
    },
    {
      label: "audio unreadable",
      expectedCause: "DOMAIN_STATE_UNREADABLE",
      damage: (studio, key) => {
        const path = cataloguePath(studio, "artifacts", `${key}.final.audio`);
        rmSync(path);
        mkdirSync(path);
      },
    },
    {
      label: "guid unreadable",
      expectedCause: "DOMAIN_STATE_UNREADABLE",
      damage: (studio, key) => {
        const folder = cataloguePath(studio, "episodes", "test");
        mkdirSync(folder, { recursive: true });
        writeFileSync(join(folder, `${key}.guid.json`), "{ torn");
      },
    },
    {
      label: "guids different",
      expectedCause: "DOMAIN_STATE_UNREADABLE",
      damage: (studio, key) => {
        const folder = cataloguePath(studio, "episodes", "test");
        mkdirSync(folder, { recursive: true });
        writeFileSync(
          join(folder, `${key}.guid.json`),
          JSON.stringify({ feed: "test", artifactKey: key, guid: guidA }),
        );
        writeFileSync(
          join(folder, `${key}.json`),
          JSON.stringify({
            feed: "test",
            artifactKey: key,
            guid: guidB,
            stage: "published",
            audioAddress: "https://origin.example/test/b.m4a",
          }),
        );
      },
    },
    {
      label: "Episode unreadable",
      expectedCause: "DOMAIN_STATE_UNREADABLE",
      damage: (studio, key) => {
        const folder = cataloguePath(studio, "episodes", "test");
        mkdirSync(folder, { recursive: true });
        writeFileSync(join(folder, `${key}.json`), "{ torn");
      },
    },
    {
      label: "Episode withdrawn",
      expectedCause: "DOMAIN_EPISODE_WITHDRAWN",
      damage: (studio, key) => {
        const folder = cataloguePath(studio, "episodes", "test");
        mkdirSync(folder, { recursive: true });
        writeFileSync(
          join(folder, `${key}.json`),
          JSON.stringify({
            feed: "test",
            artifactKey: key,
            guid: guidA,
            stage: "withdrawn",
            audioAddress: "https://origin.example/test/a.m4a",
          }),
        );
      },
    },
  ];

  test.each(publishDamages)(
    "publish Plan and publish give the same cause and reason when $label",
    async ({ expectedCause, damage }) => {
      const studio = skeleton();
      const key = await promotedArtifact(studio, "run-c1");
      damage(studio, key);
      const callsBefore = studio.fakes.publish.calls.length;
      const plan = await studio.run([
        "episode",
        "publish",
        "plan",
        key,
        "--feed",
        "test",
      ]);
      expect(studio.fakes.publish.calls.length).toBe(callsBefore);
      const command = await studio.run([
        "episode",
        "publish",
        key,
        "--feed",
        "test",
      ]);
      expect(plan.causeCode).toBe(expectedCause);
      expect({ causeCode: plan.causeCode, message: plan.message }).toEqual({
        causeCode: command.causeCode,
        message: command.message,
      });
    },
  );

  test("publish Plan says kept when only the Episode record holds the guid, and notes remote checks run at publish", async () => {
    const studio = skeleton();
    const key = await promotedArtifact(studio, "run-c1-kept");
    const published = await studio.run([
      "episode",
      "publish",
      key,
      "--feed",
      "test",
    ]);
    const guid = String(Reflect.get(Object(published.data), "guid"));
    rmSync(cataloguePath(studio, "episodes", "test", `${key}.guid.json`));

    const plan = await studio.run([
      "episode",
      "publish",
      "plan",
      key,
      "--feed",
      "test",
    ]);
    expect(plan).toMatchObject({
      causeCode: "SUCCESS_UNCHANGED",
      data: { guid: { kind: "kept", guid } },
    });
    expect(plan.message).toContain("Sign-in");
    expect(plan.message).toContain("Feed");
    expect(plan.message).toContain("Credential");
  });
});

describe("D1, D2, D3: the promote Plan for audio matches promote", () => {
  test.each([
    {
      label: "Source missing",
      expectedCause: "DOMAIN_STATE_UNREADABLE",
      damage: (studio: ReturnType<typeof skeleton>, key: string) => {
        rmSync(cataloguePath(studio, "artifacts", `${key}.source.md`));
      },
    },
    {
      label: "Source changed",
      expectedCause: "DOMAIN_STATE_UNREADABLE",
      damage: (studio: ReturnType<typeof skeleton>, key: string) => {
        writeFileSync(
          cataloguePath(studio, "artifacts", `${key}.source.md`),
          "# Altered\n",
        );
      },
    },
    {
      label: "Source unreadable",
      expectedCause: "DOMAIN_STATE_UNREADABLE",
      damage: (studio: ReturnType<typeof skeleton>, key: string) => {
        const path = cataloguePath(studio, "artifacts", `${key}.source.md`);
        rmSync(path);
        mkdirSync(path);
      },
    },
    {
      label: "Job record unreadable",
      expectedCause: "DOMAIN_STATE_UNREADABLE",
      damage: (studio: ReturnType<typeof skeleton>, key: string) => {
        const folder = cataloguePath(studio, "jobs");
        mkdirSync(folder, { recursive: true });
        writeFileSync(join(folder, `${key}.final.json`), "{ torn");
      },
    },
  ])(
    "D1: promote Plan and promote give the same cause and reason when $label",
    async ({ expectedCause, damage }) => {
      const studio = skeleton();
      const key = await makePreview(studio, "run-d1");
      damage(studio, key);
      const callsBefore = studio.fakes.studio.calls.length;
      const plan = await studio.run(["artifact", "promote", "plan", key]);
      expect(studio.fakes.studio.calls.length).toBe(callsBefore);
      const command = await studio.run(["artifact", "promote", key]);
      expect(plan.causeCode).toBe(expectedCause);
      expect({ causeCode: plan.causeCode, message: plan.message }).toEqual({
        causeCode: command.causeCode,
        message: command.message,
      });
    },
  );

  test("D1: promote Plan and promote give the same cause and reason when a recorded Job has another Source", async () => {
    const studio = skeleton({
      studio: new FakeStudio({ ticksToComplete: 5 }),
    });
    const key = await makePreview(studio, "run-d1-src");
    expect(
      await studio.run(["artifact", "promote", key, "--timeout", "2"]),
    ).toMatchObject({ causeCode: "DOMAIN_JOB_PENDING" });
    const jobPath = cataloguePath(studio, "jobs", `${key}.final.json`);
    const record: unknown = JSON.parse(await Bun.file(jobPath).text());
    writeFileSync(
      jobPath,
      JSON.stringify({ ...Object(record), sourceSha256: "0".repeat(64) }),
    );

    const plan = await studio.run(["artifact", "promote", "plan", key]);
    const command = await studio.run(["artifact", "promote", key]);
    expect(plan.causeCode).toBe("DOMAIN_SOURCE_CHANGED");
    expect({ causeCode: plan.causeCode, message: plan.message }).toEqual({
      causeCode: command.causeCode,
      message: command.message,
    });
  });

  test("D1: promote Plan and promote give the same cause and reason when a recorded Job has other Settings", async () => {
    const packs: unknown[] = [...builtInPacks];
    const studio = skeleton({
      studio: new FakeStudio({ ticksToComplete: 5 }),
      packs,
    });
    const key = await makePreview(studio, "run-d1-set");
    expect(
      await studio.run(["artifact", "promote", key, "--timeout", "2"]),
    ).toMatchObject({ causeCode: "DOMAIN_JOB_PENDING" });
    packs[0] = JSON.parse(
      JSON.stringify(builtInPacks[0]).replace('"default"', '"long"'),
    );

    const plan = await studio.run(["artifact", "promote", "plan", key]);
    const command = await studio.run(["artifact", "promote", key]);
    expect(plan.causeCode).toBe("DOMAIN_SETTINGS_CHANGED");
    expect({ causeCode: plan.causeCode, message: plan.message }).toEqual({
      causeCode: command.causeCode,
      message: command.message,
    });
  });

  test("D2: after a pending Job the promote Plan names it, counts 0 new Jobs, and promote creates none", async () => {
    const studio = skeleton({
      studio: new FakeStudio({ ticksToComplete: 5 }),
    });
    const key = await makePreview(studio, "run-d2");
    expect(
      await studio.run(["artifact", "promote", key, "--timeout", "2"]),
    ).toMatchObject({ causeCode: "DOMAIN_JOB_PENDING" });
    const jobRecord: unknown = JSON.parse(
      await Bun.file(cataloguePath(studio, "jobs", `${key}.final.json`)).text(),
    );
    const jobKey = String(Reflect.get(Object(jobRecord), "jobKey"));
    const callsBefore = studio.fakes.studio.calls.length;

    const plan = await studio.run(["artifact", "promote", "plan", key]);
    expect(studio.fakes.studio.calls.length).toBe(callsBefore);
    expect(plan).toMatchObject({
      causeCode: "SUCCESS_UNCHANGED",
      data: {
        artifact: key,
        quota: { studioJobs: 0 },
      },
    });
    expect(plan.message).toContain(jobKey);
    const studioCalls: unknown = Reflect.get(Object(plan.data), "studioCalls");
    expect(Array.isArray(studioCalls)).toBe(true);
    const callLines = Array.isArray(studioCalls) ? studioCalls.map(String) : [];
    expect(callLines.some((line) => line.includes("create"))).toBe(false);

    const promoted = await studio.run(["artifact", "promote", key]);
    expect(promoted).toMatchObject({ causeCode: "SUCCESS_COMPLETED" });
    expect(studio.fakes.studio.created.length).toBe(2);
  });

  test("D3: a Job record with no Job key counts at most one new Job and refuses nothing even when Source and Settings differ", async () => {
    const studio = skeleton();
    const key = await makePreview(studio, "run-d3");
    const jobsFolder = cataloguePath(studio, "jobs");
    mkdirSync(jobsFolder, { recursive: true });
    writeFileSync(
      join(jobsFolder, `${key}.final.json`),
      JSON.stringify({
        requestKey: `${key}:final`,
        jobKey: null,
        studio: "fake-studio",
        sourceSha256: "0".repeat(64),
        studioSettings: { archetype: "audio-overview", length: "long" },
      }),
    );

    const plan = await studio.run(["artifact", "promote", "plan", key]);
    expect(plan).toMatchObject({
      causeCode: "SUCCESS_UNCHANGED",
      data: {
        artifact: key,
        quota: { studioJobsAtMost: 1 },
      },
    });
    expect(plan.message).toContain("at most one");
    expect(plan.message).toContain("only the Studio knows");
  });
});

describe("the promote Plan for a meme matches promote", () => {
  test.each([
    { label: "is damaged", body: () => "{ torn" },
    {
      label: "names another copy",
      body: () =>
        JSON.stringify({ contentHash: "0".repeat(64), folder: "folder-a" }),
    },
  ])(
    "promote Plan and promote give the same cause and reason when the saved Keep folder $label",
    async ({ body }) => {
      const studio = skeleton();
      const key = `art-${await makePicture(studio)}`;
      const { fingerprint, yes } = await planPromoteMeme(studio, key);
      const folder = cataloguePath(studio, "keep-places");
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, `${fingerprint}.json`), body());

      const plan = await studio.run(["artifact", "promote", "plan", key]);
      const command = await studio.run(yes);
      expect(command.causeCode).toBe("DOMAIN_STATE_UNREADABLE");
      expect({ causeCode: plan.causeCode, message: plan.message }).toEqual({
        causeCode: command.causeCode,
        message: command.message,
      });
      expect(studio.fakes.keep.puts).toEqual([]);
    },
  );
});
