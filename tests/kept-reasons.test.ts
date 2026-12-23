import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { keepEnding, causeFrom } from "../src/commands/change-ending.ts";
import type { EndingCause } from "../src/commands/change-ending.ts";
import { DriveKeep } from "../src/drive/keep.ts";
import { RecordedDrive, keepFolder } from "./support/fakes/drive.ts";
import { FakeKeep } from "./support/fakes/keep.ts";
import { makePreview, publishSecret, skeleton } from "./support/skeleton.ts";

type Harness = ReturnType<typeof skeleton>;

const makeArgv = (studio: Harness, run: string) => [
  "artifact",
  "make",
  "--source",
  studio.note,
  "--run",
  run,
];

const publishArgv = (key: string) => [
  "episode",
  "publish",
  key,
  "--feed",
  "test",
];

const messageFirst = (rerun: string) =>
  `Do what the message names first. Only when it names nothing else, run state report to see the change, then run ${rerun} with the same key.`;

const jobMayExist = (rerun: string) =>
  `A Studio Job may already exist, and running again starts another one when the Studio does not list it. Look in the Studio first, then run ${rerun}.`;

async function finalArtifact(studio: Harness, run: string): Promise<string> {
  const key = await makePreview(studio, run);
  expect(await studio.run(["artifact", "promote", key])).toMatchObject({
    causeCode: "SUCCESS_COMPLETED",
  });
  return key;
}

function readOnlyFolder(studio: Harness, ...names: string[]): string {
  const path = join(studio.stateRoot, "catalogue", ...names);
  mkdirSync(path, { recursive: true });
  chmodSync(path, 0o500);
  return path;
}

const writeRepair =
  "Free disk space or let your user write the catalogue folder, then run the command again.";

describe("a Studio error thrown inside the work reaches the message", () => {
  const thrown =
    "The Studio refused made-up@example.com for now. Wait a minute.";
  const shown = "The Studio refused <an account> for now. Wait a minute";

  test("before anything starts, make refuses with the reason and does not blame the state folder", async () => {
    const studio = skeleton();
    studio.fakes.studio.findError = { finds: 1, text: thrown };
    expect(await studio.run(makeArgv(studio, "run-early"))).toMatchObject({
      causeCode: "DOMAIN_STEP_FAILED",
      exitCode: 3,
      transactionState: "unchanged",
      message: `Nothing was made for Run run-early: ${shown}.`,
      repairAction: "Do what the message names, then run this command again.",
    });
    expect(studio.fakes.studio.created.length).toBe(0);
  });

  test("before anything starts, promote refuses with the reason and does not blame the state folder", async () => {
    const studio = skeleton();
    const key = await makePreview(studio, "run-early");
    studio.fakes.studio.findError = { finds: 1, text: thrown };
    expect(await studio.run(["artifact", "promote", key])).toMatchObject({
      causeCode: "DOMAIN_STEP_FAILED",
      exitCode: 3,
      transactionState: "unchanged",
      message: `Nothing was promoted for ${key}: ${shown}.`,
      repairAction: "Do what the message names, then run this command again.",
    });
  });

  test("while the new Job is read back, make is unconfirmed and says why", async () => {
    const studio = skeleton();
    studio.fakes.studio.findError = { finds: 2, text: thrown };
    expect(await studio.run(makeArgv(studio, "run-back"))).toMatchObject({
      causeCode: "DOMAIN_CHANGE_UNCONFIRMED",
      message: `Run run-back is not confirmed: ${shown}. ${jobMayExist(`artifact make --source ${studio.note} --run run-back`)}`,
      repairAction: messageFirst("artifact make --source <file> --run <key>"),
    });
  });

  test("while the Job is waited for, make is partial and says why", async () => {
    const studio = skeleton();
    studio.fakes.studio.findError = { finds: 3, text: thrown };
    expect(await studio.run(makeArgv(studio, "run-wait"))).toMatchObject({
      causeCode: "DOMAIN_CHANGE_PARTIAL",
      message: `Run run-wait: The change stopped before its last step: ${shown}. To finish it, run artifact make --source ${studio.note} --run run-wait.`,
      effects: { completed: ["job.start"], remaining: ["record.preview"] },
    });
  });

  test("while the Job is created, promote is unconfirmed and says why", async () => {
    const studio = skeleton();
    const key = await makePreview(studio, "run-create");
    studio.fakes.studio.rateLimitCreates = 1;
    expect(await studio.run(["artifact", "promote", key])).toMatchObject({
      causeCode: "DOMAIN_CHANGE_UNCONFIRMED",
      message: `Promoting ${key} is not confirmed: The Studio is rate limited. ${jobMayExist(`artifact promote ${key}`)}`,
      repairAction: messageFirst("the same artifact promote command"),
    });
  });

  test("control: a read-back that finds no Job and throws nothing names no reason", async () => {
    const studio = skeleton();
    studio.fakes.studio.listing = "unlisted";
    expect(await studio.run(makeArgv(studio, "run-quiet"))).toMatchObject({
      causeCode: "DOMAIN_CHANGE_UNCONFIRMED",
      message: `Run run-quiet is not confirmed. ${jobMayExist(`artifact make --source ${studio.note} --run run-quiet`)}`,
    });
  });
});

describe("an error thrown by a check before the change reaches the message", () => {
  const thrown = "The check for made-up@example.com lost its connection.";
  const refusal = {
    causeCode: "DOMAIN_STEP_FAILED",
    exitCode: 3,
    transactionState: "unchanged",
    message:
      "A check failed before anything changed: The check for <an account> lost its connection.",
    repairAction: "Do what the message names, then run this command again.",
  };
  const reject = () => Promise.reject(new Error(thrown));

  test.each([
    [
      "the Studio's Job list",
      (studio: Harness) => {
        studio.fakes.studio.findError = { finds: 0, text: thrown };
      },
    ],
    [
      "the Sign-in Port",
      (studio: Harness) => {
        studio.fakes.signIn.check = reject;
      },
    ],
  ])("%s, in make and in promote", async (_which, breakCheck) => {
    const studio = skeleton();
    const key = await makePreview(studio, "run-check");
    breakCheck(studio);
    expect(await studio.run(makeArgv(studio, "run-check"))).toMatchObject(
      refusal,
    );
    expect(await studio.run(["artifact", "promote", key])).toMatchObject(
      refusal,
    );
  });

  test("the Keep Port's readiness, in promote", async () => {
    const studio = skeleton();
    const key = await makePreview(studio, "run-ready");
    studio.fakes.keep.ready = reject;
    expect(await studio.run(["artifact", "promote", key])).toMatchObject(
      refusal,
    );
  });
});

test("a failed Job's reason names no account and no URL query", async () => {
  const studio = skeleton();
  studio.fakes.studio.failWith =
    "made-up@example.com has no quota, see https://studio.example.com/quota?token=made-up#top";
  expect(await studio.run(makeArgv(studio, "run-failed"))).toMatchObject({
    causeCode: "DOMAIN_JOB_FAILED",
    message:
      "Run run-failed: Studio Job fake-job-1 failed: <an account> has no quota, see https://studio.example.com/quota.",
  });
});

describe("a Keep error thrown inside the work reaches the message", () => {
  test("Drive's rate limit and its repair reach promote, and the rerun finishes the copy", async () => {
    const drive = new RecordedDrive({ rateLimitUploads: [3] });
    const studio = skeleton({
      keepPort: new DriveKeep({
        folder: keepFolder,
        account: { ok: true, value: "made-up@example.com" },
        gog: drive.gog,
        write: drive.write,
        stage: drive.stage,
      }),
    });
    const key = await makePreview(studio, "run-drive");
    expect(await studio.run(["artifact", "promote", key])).toMatchObject({
      causeCode: "DOMAIN_CHANGE_UNCONFIRMED",
      message: `Promoting ${key} is not confirmed: Drive rate limited the Keep Port (Error: googleapi: Error 429: Rate Limit Exceeded, rateLimitExceeded). Wait a minute, then run the same artifact promote command again; it finishes the copy and uploads no file that Drive already holds. To resume it, run artifact promote ${key}.`,
    });
    expect(await studio.run(["artifact", "promote", key])).toMatchObject({
      causeCode: "SUCCESS_COMPLETED",
    });
  });

  test("an error while the Keep copy is read back leaves the Artifact a Preview and says why", async () => {
    const studio = skeleton({ keep: new FakeKeep({ findsBeforeError: 1 }) });
    const key = await makePreview(studio, "run-reread");
    expect(await studio.run(["artifact", "promote", key])).toMatchObject({
      causeCode: "DOMAIN_CHANGE_UNCONFIRMED",
      message: `Promoting ${key} is not confirmed: The Keep Port lost its connection. To resume it, run artifact promote ${key}.`,
      effects: {
        completed: ["job.start"],
        remaining: ["record.final"],
        uncertain: ["keep.copy"],
      },
    });
  });
});

describe("a catalogue error thrown inside the work reaches the message", () => {
  test("make names the Job record it could not write and the repair, and creates no Job", async () => {
    const studio = skeleton();
    const folder = readOnlyFolder(studio, "jobs");
    const made = await studio.run(makeArgv(studio, "run-blocked"));
    expect(made).toMatchObject({ causeCode: "DOMAIN_CHANGE_UNCONFIRMED" });
    expect(made.message).toStartWith(
      `Run run-blocked is not confirmed: ${join(folder, "run-blocked.preview.json")} was not written and is unchanged: `,
    );
    expect(made.message).toEndWith(
      `${writeRepair} ${jobMayExist(`artifact make --source ${studio.note} --run run-blocked`)}`,
    );
    expect(studio.fakes.studio.created.length).toBe(0);
  });

  test("publish names the guid record it could not write and the repair, and publishes nothing", async () => {
    const studio = skeleton();
    const key = await finalArtifact(studio, "run-guid");
    const folder = readOnlyFolder(studio, "episodes", "test");
    const published = await studio.run(publishArgv(key));
    expect(published).toMatchObject({ causeCode: "DOMAIN_CHANGE_UNCONFIRMED" });
    expect(published.message).toStartWith(
      `Publishing test/${key} is not confirmed: ${join(folder, `${key}.guid.json`)} was not written and is unchanged: `,
    );
    expect(published.message).toEndWith(
      `${writeRepair} Run episode publish ${key} --feed test again; it keeps the same guid.`,
    );
    expect(studio.fakes.publish.published.length).toBe(0);
  });

  test("publish names the Episode record it could not write after the origin took the Episode", async () => {
    let blocked = "";
    const studio = skeleton({
      publishScript: {
        onPublish: () => {
          mkdirSync(blocked);
        },
      },
    });
    const key = await finalArtifact(studio, "run-record");
    blocked = join(
      studio.stateRoot,
      "catalogue",
      "episodes",
      "test",
      `${key}.json`,
    );
    const published = await studio.run(publishArgv(key));
    expect(published).toMatchObject({ causeCode: "DOMAIN_CHANGE_UNCONFIRMED" });
    expect(published.message).toStartWith(
      `Publishing test/${key} is not confirmed: ${blocked} was not written: `,
    );
  });
});

describe("a Publish or Credentials error stays generic, because it can carry a Credential", () => {
  const withheld =
    "a step failed, and its error text is not shown because it can hold a Credential";

  test("an origin that refuses the upload leaves publish unconfirmed with no error text", async () => {
    const studio = skeleton({ publishScript: { failWithSecret: true } });
    const key = await finalArtifact(studio, "run-origin");
    expect(await studio.run(publishArgv(key))).toMatchObject({
      causeCode: "DOMAIN_CHANGE_UNCONFIRMED",
      message: `Publishing test/${key} is not confirmed: ${withheld}. Run episode publish ${key} --feed test again; it keeps the same guid.`,
    });
    expect(
      studio.outputs.filter((output) => output.includes(publishSecret)),
    ).toEqual([]);
  });

  test("a Credentials Port that throws leaves publish partial with no error text", async () => {
    const studio = skeleton({ credentialsScript: { failAfterLeases: 1 } });
    const key = await finalArtifact(studio, "run-lease");
    expect(await studio.run(publishArgv(key))).toMatchObject({
      causeCode: "DOMAIN_CHANGE_PARTIAL",
      message: `The guid of test/${key} is recorded and the Episode is not published: ${withheld}. Run the same command again; it keeps the same guid.`,
    });
    expect(
      studio.outputs.filter((output) => output.includes(publishSecret)),
    ).toEqual([]);
  });
});

test("a kept error is still thrown, so the kernel sees that the work failed", async () => {
  const error = new Error("made-up failure.");
  const work = keepEnding<EndingCause>(causeFrom);
  expect(work.result()).toEqual({ kind: "not-run" });
  const caught: unknown = await work
    .run(() => Promise.reject(error))
    .catch((thrown: unknown) => thrown);
  expect({ kept: work.result(), caught }).toEqual({
    kept: { kind: "threw", reason: "made-up failure" },
    caught: error,
  });
});

test.each([
  [
    'Post "https://upload.example.com/files?uploadType=resumable&upload_id=made-up": connection reset.',
    'Post "https://upload.example.com/files": connection reset',
  ],
  [
    "see HTTPS://example.com/a#made-up and ws://example.com?key=made-up now",
    "see HTTPS://example.com/a and ws://example.com now",
  ],
  [
    "no URL here? it's #1, and https://example.com/a stays",
    "no URL here? it's #1, and https://example.com/a stays",
  ],
])(
  "a shown error drops the query and fragment of each URL: %s",
  (text, reason) => {
    expect(causeFrom(new Error(text))).toEqual({ kind: "threw", reason });
  },
);
