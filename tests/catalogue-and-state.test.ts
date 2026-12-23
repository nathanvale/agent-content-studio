import { describe, expect, test } from "bun:test";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { contractFor, runInProcess } from "agent-cli-kernel";
import { stateAddon } from "agent-cli-kernel/addons/state";
import { Catalogue } from "../src/catalogue/catalogue.ts";
import { commands } from "../src/commands.ts";
import { causes } from "../src/commands/causes.ts";
import { builtInPacks } from "../src/commands/settings.ts";
import { stateReport } from "../src/commands/state-report.ts";
import { reportIdentity } from "../src/commands/stations.ts";
import { audioOverviewSettings, parsePack } from "../src/settings/rules.ts";
import { loadedState } from "../src/shared/loaded-state.ts";
import { FakeStudio } from "./support/fakes/studio.ts";
import { makePreview, skeleton } from "./support/skeleton.ts";

type Harness = ReturnType<typeof skeleton>;

const catalogueFile = (studio: Harness, ...parts: string[]) =>
  join(studio.stateRoot, "catalogue", ...parts);

const makeArgv = (studio: Harness, run: string, source = studio.note) => [
  "artifact",
  "make",
  "--source",
  source,
  "--run",
  run,
];

async function finalPair(studio: Harness) {
  const first = await makePreview(studio, "run-first");
  const second = await makePreview(studio, "run-second");
  await studio.run(["artifact", "promote", first]);
  await studio.run(["artifact", "promote", second]);
  return [first, second] as const;
}

describe("Job recovery", () => {
  test("a record with no Job key and no listed Job is replaced, so a changed Source can start the Run", async () => {
    const studio = skeleton({
      studio: new FakeStudio({ rateLimitCreates: 1 }),
    });
    expect(await studio.run(makeArgv(studio, "run-stale"))).toMatchObject({
      causeCode: "DOMAIN_CHANGE_UNCONFIRMED",
    });
    writeFileSync(studio.note, "# A made-up note\n\nA different idea.\n");
    expect(await studio.run(makeArgv(studio, "run-stale"))).toMatchObject({
      causeCode: "SUCCESS_COMPLETED",
    });
    expect(studio.fakes.studio.created.length).toBe(1);
  });

  test("a listed Job whose key differs from the recorded Job key is refused", async () => {
    const studio = skeleton({
      studio: new FakeStudio({ ticksToComplete: 5 }),
    });
    await studio.run([...makeArgv(studio, "run-other"), "--timeout", "2"]);
    const record = catalogueFile(studio, "jobs", "run-other.preview.json");
    writeFileSync(
      record,
      readFileSync(record, "utf8").replace(/fake-job-\d+/, "fake-job-99"),
    );
    const resumed = await studio.run(makeArgv(studio, "run-other"));
    expect(resumed).toMatchObject({ causeCode: "DOMAIN_JOB_NOT_RECORDED" });
    expect(resumed.message).toContain("records Job fake-job-99");
  });

  test("a changed Setting is named in the refusal, and a Layer change with the same values resumes", async () => {
    const packs: unknown[] = [...builtInPacks];
    const studio = skeleton({
      studio: new FakeStudio({ ticksToComplete: 5 }),
      packs,
    });
    const key = await makePreview(studio, "run-pack");
    await studio.run(["artifact", "promote", key, "--timeout", "2"]);
    const text = JSON.stringify(builtInPacks[0]);
    packs[0] = JSON.parse(text.replace('"default"', '"long"'));
    const refused = await studio.run(["artifact", "promote", key]);
    expect(refused).toMatchObject({ causeCode: "DOMAIN_SETTINGS_CHANGED" });
    expect(refused.message).toContain("length: default to long");
    packs[0] = JSON.parse(text.replace('"length":"default",', ""));
    expect(await studio.run(["artifact", "promote", key])).toMatchObject({
      causeCode: "SUCCESS_COMPLETED",
    });
  });
});

describe("a record stored under another key is unreadable", () => {
  test("a Job record copied to another Run's path refuses that Run", async () => {
    const studio = skeleton({
      studio: new FakeStudio({ ticksToComplete: 5 }),
    });
    await studio.run([...makeArgv(studio, "run-a"), "--timeout", "2"]);
    copyFileSync(
      catalogueFile(studio, "jobs", "run-a.preview.json"),
      catalogueFile(studio, "jobs", "run-b.preview.json"),
    );
    expect(await studio.run(makeArgv(studio, "run-b"))).toMatchObject({
      causeCode: "DOMAIN_STATE_UNREADABLE",
    });
  });

  test("a guid record copied to another Artifact's path refuses its publish", async () => {
    const studio = skeleton();
    const [first, second] = await finalPair(studio);
    await studio.run(["episode", "publish", first, "--feed", "test"]);
    copyFileSync(
      catalogueFile(studio, "episodes", "test", `${first}.guid.json`),
      catalogueFile(studio, "episodes", "test", `${second}.guid.json`),
    );
    expect(
      await studio.run(["episode", "publish", second, "--feed", "test"]),
    ).toMatchObject({ causeCode: "DOMAIN_STATE_UNREADABLE" });
  });

  test("an Episode record copied to another Artifact's path refuses its publish and is listed as unreadable", async () => {
    const studio = skeleton();
    const [first, second] = await finalPair(studio);
    await studio.run(["episode", "publish", first, "--feed", "test"]);
    copyFileSync(
      catalogueFile(studio, "episodes", "test", `${first}.json`),
      catalogueFile(studio, "episodes", "test", `${second}.json`),
    );
    expect(
      await studio.run(["episode", "publish", second, "--feed", "test"]),
    ).toMatchObject({ causeCode: "DOMAIN_STATE_UNREADABLE" });
    expect(await studio.run(["state", "report"])).toMatchObject({
      data: {
        episodes: [{ artifact: first }],
        unreadable: [expect.stringContaining("different key")],
      },
    });
  });

  test("state report lists a copied Artifact record as unreadable, not as an Artifact", async () => {
    const studio = skeleton();
    const key = await makePreview(studio, "run-real");
    copyFileSync(
      catalogueFile(studio, "artifacts", `${key}.json`),
      catalogueFile(studio, "artifacts", "art-run-copied.json"),
    );
    expect(await studio.run(["state", "report"])).toMatchObject({
      data: {
        artifacts: [{ artifact: key }],
        unreadable: [expect.stringContaining("different key")],
      },
    });
  });
});

describe("input that must fail closed", () => {
  test("a Pack file version beyond the safe integers is refused", () => {
    const text = JSON.stringify(builtInPacks[0]).replace(
      '"version":1',
      '"version":9007199254740993',
    );
    expect(parsePack(JSON.parse(text), audioOverviewSettings)).toMatchObject({
      ok: false,
    });
  });

  test.each([["it's here.md"], ["-dash.md"]])(
    "the unconfirmed rerun command quotes the Source path %p",
    async (name) => {
      const studio = skeleton({
        studio: new FakeStudio({ loseCreateReplies: 1 }),
      });
      copyFileSync(studio.note, join(dirname(studio.note), name));
      const lost = await studio.run(makeArgv(studio, "run-quote", name));
      expect(lost).toMatchObject({ causeCode: "DOMAIN_CHANGE_UNCONFIRMED" });
      expect(lost.message).toContain(
        `--source '${name.replaceAll("'", "'\\''")}' --run run-quote`,
      );
    },
  );

  test("a history that cannot be read is marked unreadable, not shown as no facts", () => {
    const corrupt = loadedState({ ok: false, reason: "corrupt" });
    expect(corrupt.facts).toBeNull();
    expect(corrupt.unreadable).toContain("is corrupt");
    expect(
      loadedState({ ok: true, history: { facts: { run: "run-x" } } }),
    ).toEqual({ facts: { run: "run-x" }, unreadable: null });
  });
});

describe("state report through the command", () => {
  test("an unfinished change whose history cannot be read is marked unreadable in the report", async () => {
    const studio = skeleton({
      studio: new FakeStudio({ loseCreateReplies: 1 }),
    });
    await studio.run(makeArgv(studio, "run-history"));
    const state = stateAddon({
      root: join(studio.stateRoot, "journal"),
      report: reportIdentity,
    });
    const failingHistory: typeof state = {
      ...state,
      history: () => Promise.resolve({ ok: false, reason: "corrupt" }),
    };
    const contract = contractFor({
      cli: "agent-content-studio",
      commands: [
        ...commands,
        stateReport(
          failingHistory,
          new Catalogue(join(studio.stateRoot, "catalogue")),
        ),
      ],
      causes,
      state: state.descriptor,
      installedAddons: ["state"],
    });
    const ran = await runInProcess(contract, {
      addons: {},
      emergencyRecord: state.emergencyRecord,
    })(["state", "report"]);
    const envelope = ran.kind === "envelope" ? ran.envelope : undefined;
    expect(envelope?.result).toMatchObject({
      causeCode: "SUCCESS_UNCHANGED",
      data: {
        unfinished: [
          {
            command: "agent-content-studio.artifact-make",
            facts: null,
            unreadable:
              "The history of this change is corrupt; run state report again, and if it stays corrupt, inspect the state journal by hand.",
          },
        ],
      },
    });
  });
});
