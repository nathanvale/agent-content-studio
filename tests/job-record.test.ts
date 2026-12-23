import { describe, expect, test } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FakeStudio } from "./support/fakes/studio.ts";
import { makePreview, skeleton } from "./support/skeleton.ts";

type Harness = ReturnType<typeof skeleton>;

const slowStudio = () =>
  skeleton({ studio: new FakeStudio({ ticksToComplete: 5 }) });

const makeArgv = (studio: Harness, run: string) => [
  "artifact",
  "make",
  "--source",
  studio.note,
  "--run",
  run,
];

const jobRecordPath = (studio: Harness, name: string) =>
  join(studio.stateRoot, "catalogue", "jobs", `${name}.json`);

const jobRecord = (studio: Harness, name: string) =>
  readFileSync(jobRecordPath(studio, name), "utf8");

const runAgainThenNewRun =
  "Run the same command again first, because a Studio can list a Job late. If the Job is still not listed, start a new Run: run artifact make without --run, and promote the new Preview.";

const makeNotListedRepair =
  "If state report shows a Preview for this Run, promote it with artifact promote. Otherwise run the same command again first, because a Studio can list a Job late. If the Job is still not listed, start a new Run: run artifact make without --run, and promote the new Preview.";

const partialRepair = (rerun: string) =>
  `Do what the message names first. Only when it names nothing else, run state report to see the change, then run ${rerun} with the same key; it finds what was done before doing anything again.`;

const makePartialRepair = partialRepair(
  "artifact make --source <file> --run <key>",
);

const promotePartialRepair = partialRepair("the same artifact promote command");

const findsOf = (studio: Harness, requestKey: string) =>
  studio.fakes.studio.calls.filter((call) => call === `findJob ${requestKey}`)
    .length;

describe("a recorded Job the Studio does not list is never created again", () => {
  test("make refuses the resume, creates no Job and keeps the recorded Job key", async () => {
    const studio = slowStudio();
    const argv = makeArgv(studio, "run-lost");
    expect(await studio.run([...argv, "--timeout", "2"])).toMatchObject({
      causeCode: "DOMAIN_JOB_PENDING",
    });
    const recorded = jobRecord(studio, "run-lost.preview");
    expect(recorded).toContain("fake-job-1");
    studio.fakes.studio.listing = "unlisted";
    expect(await studio.run(argv)).toMatchObject({
      causeCode: "DOMAIN_JOB_NOT_LISTED",
      exitCode: 3,
      transactionState: "unchanged",
      message: `The Studio does not list Job fake-job-1, which user state records for this request. ${runAgainThenNewRun}`,
      repairAction: makeNotListedRepair,
    });
    expect(studio.fakes.studio.created.length).toBe(1);
    expect(jobRecord(studio, "run-lost.preview")).toBe(recorded);
  });

  test("promote refuses the resume, creates no Job and keeps the recorded Job key", async () => {
    const studio = slowStudio();
    const key = await makePreview(studio, "run-lost");
    const argv = ["artifact", "promote", key];
    expect(await studio.run([...argv, "--timeout", "2"])).toMatchObject({
      causeCode: "DOMAIN_JOB_PENDING",
    });
    const recorded = jobRecord(studio, `${key}.final`);
    expect(recorded).toContain("fake-job-2");
    studio.fakes.studio.listing = "unlisted";
    expect(await studio.run(argv)).toMatchObject({
      causeCode: "DOMAIN_JOB_NOT_LISTED",
      exitCode: 3,
      transactionState: "unchanged",
      message: `The Studio does not list Job fake-job-2, which user state records for this request. ${runAgainThenNewRun}`,
      repairAction: runAgainThenNewRun,
    });
    expect(studio.fakes.studio.created.length).toBe(2);
    expect(jobRecord(studio, `${key}.final`)).toBe(recorded);
  });

  test("make refuses a Job that goes missing between the first check and the check inside the lock", async () => {
    const studio = slowStudio();
    const argv = makeArgv(studio, "run-between");
    await studio.run([...argv, "--timeout", "2"]);
    const recorded = jobRecord(studio, "run-between.preview");
    const before = findsOf(studio, "run-between:preview");
    studio.fakes.studio.findsBeforeUnlisting = 1;
    expect(await studio.run(argv)).toMatchObject({
      causeCode: "DOMAIN_JOB_NOT_LISTED",
      transactionState: "unchanged",
      message: `The Studio does not list Job fake-job-1, which user state records for this request. ${runAgainThenNewRun}`,
    });
    expect(findsOf(studio, "run-between:preview") - before).toBe(2);
    expect(studio.fakes.studio.created.length).toBe(1);
    expect(jobRecord(studio, "run-between.preview")).toBe(recorded);
  });

  test.each([
    ["at the first check", 0],
    ["at the check inside the lock", 1],
  ])(
    "make of a finished Run whose Job is not listed %s points to promote, and promote succeeds",
    async (_when, finds) => {
      const studio = skeleton();
      const key = await makePreview(studio, "run-done");
      studio.fakes.studio.findsBeforeUnlisting = finds;
      expect(await studio.run(makeArgv(studio, "run-done"))).toMatchObject({
        causeCode: "DOMAIN_JOB_NOT_LISTED",
        transactionState: "unchanged",
        message: `The Studio does not list the Job of Run run-done, and Preview ${key} is already recorded for that Run. Run artifact promote ${key} to use it; start a new Run with artifact make without --run only to make another Preview.`,
        repairAction: makeNotListedRepair,
      });
      expect(studio.fakes.studio.created.length).toBe(1);
      studio.fakes.studio.findsBeforeUnlisting = undefined;
      studio.fakes.studio.listing = "listed";
      expect(await studio.run(["artifact", "promote", key])).toMatchObject({
        causeCode: "SUCCESS_COMPLETED",
      });
    },
  );

  test.each([
    [
      "user state has no record of",
      (studio: Harness) => {
        rmSync(jobRecordPath(studio, "run-done.preview"));
      },
    ],
    [
      "has another key than the recorded one",
      (studio: Harness) => {
        studio.fakes.studio.giveEveryJobAnotherKey();
      },
    ],
  ])(
    "make of a finished Run whose listed Job %s points to promote, and promote succeeds",
    async (_which, change) => {
      const studio = skeleton();
      const key = await makePreview(studio, "run-done");
      change(studio);
      expect(await studio.run(makeArgv(studio, "run-done"))).toMatchObject({
        causeCode: "DOMAIN_JOB_NOT_RECORDED",
        transactionState: "unchanged",
        message: `The Studio lists a Job for Run run-done that user state does not record, and Preview ${key} is already recorded for that Run. Run artifact promote ${key} to use it; start a new Run with artifact make without --run only to make another Preview.`,
        repairAction:
          "If state report shows a Preview for this Run, promote it with artifact promote. Otherwise start a new Run: run artifact make without --run, and promote the new Preview.",
      });
      expect(studio.fakes.studio.created.length).toBe(1);
      expect(await studio.run(["artifact", "promote", key])).toMatchObject({
        causeCode: "SUCCESS_COMPLETED",
      });
    },
  );

  test("make of a Run promoted by another command meanwhile does not call its final Artifact a Preview", async () => {
    const studio = skeleton();
    const key = await makePreview(studio, "run-raced");
    const path = join(
      studio.stateRoot,
      "catalogue",
      "artifacts",
      `${key}.json`,
    );
    const { fakes } = studio;
    const findJob = fakes.studio.findJob.bind(fakes.studio);
    fakes.studio.findJob = (requestKey) => {
      const record = readFileSync(path, "utf8");
      writeFileSync(path, record.replace('"preview"', '"final"'));
      fakes.studio.listing = "unlisted";
      return findJob(requestKey);
    };
    const refused = await studio.run(makeArgv(studio, "run-raced"));
    expect(readFileSync(path, "utf8")).toContain('"final"');
    expect(refused.causeCode).toBe("DOMAIN_JOB_NOT_LISTED");
    expect(refused.message).not.toContain("artifact promote");
  });

  test("a Job listed late is refused until the Studio lists it, then the same command resumes it", async () => {
    const studio = skeleton();
    const argv = makeArgv(studio, "run-late");
    studio.fakes.studio.listing = "unlisted";
    expect(await studio.run(argv)).toMatchObject({
      causeCode: "DOMAIN_CHANGE_UNCONFIRMED",
    });
    expect(await studio.run(argv)).toMatchObject({
      causeCode: "DOMAIN_JOB_NOT_LISTED",
    });
    studio.fakes.studio.listing = "listed";
    expect(await studio.run(argv)).toMatchObject({
      causeCode: "SUCCESS_COMPLETED",
    });
    expect(studio.fakes.studio.created.length).toBe(1);
  });
});

describe("waiting accepts only the recorded Job", () => {
  test("make stops when the Studio stops listing the Job, and says to run the same command again first", async () => {
    const studio = slowStudio();
    studio.fakes.studio.onTick = () => {
      studio.fakes.studio.listing = "unlisted";
    };
    const stopped = await studio.run(makeArgv(studio, "run-gone"));
    expect(stopped).toMatchObject({
      causeCode: "DOMAIN_CHANGE_PARTIAL",
      message: `Run run-gone: The Studio does not list Job fake-job-1, which user state records for this request. ${runAgainThenNewRun}`,
      repairAction: makePartialRepair,
      effects: { completed: ["job.start"], remaining: ["record.preview"] },
    });
    expect(studio.fakes.studio.created.length).toBe(1);
    expect(jobRecord(studio, "run-gone.preview")).toContain("fake-job-1");
  });

  test("promote stops when the Studio stops listing the Job, keeps nothing and leaves the Preview", async () => {
    const studio = slowStudio();
    const key = await makePreview(studio, "run-gone");
    studio.fakes.studio.onTick = () => {
      studio.fakes.studio.listing = "unlisted";
    };
    expect(await studio.run(["artifact", "promote", key])).toMatchObject({
      causeCode: "DOMAIN_CHANGE_PARTIAL",
      message: `${key}: The Studio does not list Job fake-job-2, which user state records for this request. ${runAgainThenNewRun}`,
      repairAction: promotePartialRepair,
      effects: { completed: ["job.start"] },
    });
    expect(await studio.run(["state", "report"])).toMatchObject({
      data: { artifacts: [{ artifact: key, stage: "preview" }] },
    });
    expect(studio.fakes.keep.puts.length).toBe(0);
    expect(studio.fakes.studio.created.length).toBe(2);
    expect(jobRecord(studio, `${key}.final`)).toContain("fake-job-2");
  });

  test("make refuses a completed Job with another key and records no Preview", async () => {
    const studio = skeleton();
    studio.fakes.studio.onTick = () => {
      studio.fakes.studio.giveEveryJobAnotherKey();
    };
    const stopped = await studio.run(makeArgv(studio, "run-swap"));
    expect(stopped).toMatchObject({
      causeCode: "DOMAIN_CHANGE_PARTIAL",
      message:
        "Run run-swap: The Studio lists Job fake-job-2 for this request, and user state records Job fake-job-1, so the listed Job is not the one this Run made. Start a new Run: run artifact make without --run, and promote the new Preview.",
      repairAction: makePartialRepair,
      effects: { completed: ["job.start"], remaining: ["record.preview"] },
    });
    expect(await studio.run(["state", "report"])).toMatchObject({
      data: { artifacts: [] },
    });
    expect(studio.fakes.studio.created.length).toBe(1);
    expect(jobRecord(studio, "run-swap.preview")).toContain("fake-job-1");
  });

  test("promote refuses a completed Job with another key, keeps nothing and leaves the Preview", async () => {
    const studio = skeleton();
    const key = await makePreview(studio, "run-swap");
    studio.fakes.studio.onTick = () => {
      studio.fakes.studio.giveEveryJobAnotherKey();
    };
    const stopped = await studio.run(["artifact", "promote", key]);
    expect(stopped).toMatchObject({
      causeCode: "DOMAIN_CHANGE_PARTIAL",
      repairAction: promotePartialRepair,
      effects: { completed: ["job.start"] },
    });
    expect(stopped.message).toContain(
      "user state records Job fake-job-2, so the listed Job is not the one this Run made",
    );
    expect(await studio.run(["state", "report"])).toMatchObject({
      data: { artifacts: [{ artifact: key, stage: "preview" }] },
    });
    expect(studio.fakes.keep.puts.length).toBe(0);
    expect(studio.fakes.studio.created.length).toBe(2);
  });
});
