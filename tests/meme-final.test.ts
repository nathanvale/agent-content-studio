import { expect, test } from "bun:test";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha256Of } from "../src/keep/rules.ts";
import {
  madeUpConcept,
  makePicture,
  planMeme,
  planPromoteMeme,
  promoteMeme,
  setTestSpendingCap,
  textWith,
} from "./support/meme.ts";
import { FakeKeep } from "./support/fakes/keep.ts";
import { makePreview, skeleton } from "./support/skeleton.ts";

const imageAt = (
  studio: ReturnType<typeof skeleton>,
  run: string,
  stage: "preview" | "final",
) =>
  join(studio.stateRoot, "catalogue", "artifacts", `art-${run}.${stage}.png`);

test("approving run 2 after run 3 exists makes run 2 final, byte for byte, and sends nothing", async () => {
  const studio = skeleton();
  const runs = [
    await makePicture(studio),
    await makePicture(studio),
    await makePicture(studio),
  ];
  const second = runs[1] ?? "";
  const before = readFileSync(imageAt(studio, second, "preview"));
  const callsBefore = [...studio.fakes.imageStudio.calls];
  const promotedPlan = await planPromoteMeme(studio, `art-${second}`);
  expect(promotedPlan.plan).toMatchObject({
    message: `Plan: art-${second} becomes final exactly as it is, with nothing sent to a Studio, then the Keep Port keeps its copy.`,
    data: { studioCalls: [], quota: { studioJobs: 0 } },
  });
  expect(await studio.run(promotedPlan.yes)).toMatchObject({
    causeCode: "SUCCESS_COMPLETED",
  });
  expect(readFileSync(imageAt(studio, second, "final"))).toEqual(before);
  expect({
    draws: studio.fakes.imageStudio.calls,
    jobs: studio.fakes.studio.calls,
    keepPuts: studio.fakes.keep.puts.length,
  }).toEqual({ draws: callsBefore, jobs: [], keepPuts: 1 });
  expect(await studio.run(["state", "report"])).toMatchObject({
    data: {
      unfinished: [],
      artifacts: runs.map((run) => ({
        artifact: `art-${run}`,
        stage: run === second ? "final" : "preview",
      })),
    },
  });
});

test("a final picture is not promoted twice", async () => {
  const studio = skeleton();
  const run = await makePicture(studio);
  const { yes } = await planPromoteMeme(studio, `art-${run}`);
  await studio.run(yes);
  expect(await studio.run(yes)).toMatchObject({
    causeCode: "DOMAIN_IMAGE_FINAL",
    repairAction:
      "Use the picture as it is, or run meme make plan to start another.",
  });
  expect(studio.fakes.keep.puts.length).toBe(1);
});

test("a picture that another command makes final first is refused, and one copy is kept", async () => {
  const keep = new FakeKeep();
  const studio = skeleton({ keep });
  const run = await makePicture(studio);
  const { yes: argv } = await planPromoteMeme(studio, `art-${run}`);
  const ready = keep.ready.bind(keep);
  const other: string[] = [];
  keep.ready = async () => {
    keep.ready = ready;
    other.push((await studio.run(argv)).causeCode);
    return ready();
  };
  expect(await studio.run(argv)).toMatchObject({
    causeCode: "DOMAIN_IMAGE_FINAL",
    message: `art-${run} became final while this command waited for its lock.`,
  });
  expect(other).toEqual(["SUCCESS_COMPLETED"]);
  expect(keep.puts.length).toBe(1);
});

test("a picture that changed after it was saved is refused, and nothing is kept", async () => {
  const studio = skeleton();
  const run = await makePicture(studio);
  const { yes } = await planPromoteMeme(studio, `art-${run}`);
  writeFileSync(imageAt(studio, run, "preview"), "changed");
  expect(await studio.run(yes)).toMatchObject({
    causeCode: "DOMAIN_STATE_UNREADABLE",
    message: textWith(`The picture of art-${run}`),
  });
  expect(studio.fakes.keep.puts).toEqual([]);
});

test("a Concept that changed after it was saved is refused, and nothing is kept", async () => {
  const studio = skeleton();
  const run = await makePicture(studio);
  const { yes } = await planPromoteMeme(studio, `art-${run}`);
  writeFileSync(
    join(studio.stateRoot, "catalogue", "concepts", `art-${run}.json`),
    "{}",
  );
  expect(await studio.run(yes)).toMatchObject({
    causeCode: "DOMAIN_STATE_UNREADABLE",
    message: textWith(`The Concept of art-${run}`),
  });
  expect(studio.fakes.keep.puts).toEqual([]);
});

test("a rerun that waits while its picture becomes final cannot turn it back into a Preview", async () => {
  const studio = skeleton();
  await setTestSpendingCap(studio.stateRoot);
  const { run, yes } = await planMeme(studio);
  await studio.run(yes);
  await promoteMeme(studio, `art-${run}`);
  const callsBefore = [...studio.fakes.imageStudio.calls];
  const record = join(
    studio.stateRoot,
    "catalogue",
    "artifacts",
    `art-${run}.json`,
  );
  const aside = join(studio.home, "aside.json");
  renameSync(record, aside);
  const order: string[] = [];
  studio.fakes.imageStudio.onReady = () => {
    studio.fakes.imageStudio.onReady = undefined;
    order.push("the rerun saw no picture");
    queueMicrotask(() => {
      renameSync(aside, record);
      order.push("the picture became final");
    });
  };
  const rerun = await studio.run(yes);
  const look = await studio.run(["meme", "look", run]);
  expect(look).toMatchObject({ data: { state: "done", stage: "final" } });
  expect(rerun).toMatchObject({
    causeCode: "DOMAIN_RUN_USED",
    message: `Run ${run} already has its picture. This command sent nothing to an image Studio and spent nothing.`,
  });
  expect(order).toEqual([
    "the rerun saw no picture",
    "the picture became final",
  ]);
  expect(studio.fakes.imageStudio.calls).toEqual([
    ...callsBefore,
    `look ${run}`,
  ]);
});

test("a Keep Port that fails leaves the picture a Preview, and approving again keeps one copy", async () => {
  const studio = skeleton({ keep: new FakeKeep({ rateLimitPuts: 1 }) });
  const run = await makePicture(studio);
  const { yes: argv } = await planPromoteMeme(studio, `art-${run}`);
  expect(await studio.run(argv)).toMatchObject({
    causeCode: "DOMAIN_CHANGE_UNCONFIRMED",
  });
  expect(await studio.run(["meme", "look", run])).toMatchObject({
    data: { stage: "preview" },
  });
  expect(await studio.run(argv)).toMatchObject({
    causeCode: "SUCCESS_COMPLETED",
  });
  expect(studio.fakes.keep.puts.length).toBe(1);
});

test("a picture never becomes an Episode, before or after it is approved", async () => {
  const studio = skeleton();
  const run = await makePicture(studio);
  const tries = [
    ["episode", "publish", "plan", `art-${run}`, "--feed", "test"],
    ["episode", "publish", `art-${run}`, "--feed", "test"],
  ];
  const results = [];
  for (const argv of tries) results.push(await studio.run(argv));
  await promoteMeme(studio, `art-${run}`);
  for (const argv of tries) results.push(await studio.run(argv));
  expect(results.map((result) => result.causeCode)).toEqual(
    results.map(() => "DOMAIN_ARTIFACT_NOT_AUDIO"),
  );
  expect(studio.fakes.publish.published).toEqual([]);
});

test("a picture reads no audio Pack, and audio still does", async () => {
  const studio = skeleton({ packs: [{ packFormat: 99 }] });
  const run = await makePicture(studio);
  expect(await promoteMeme(studio, `art-${run}`)).toMatchObject({
    causeCode: "SUCCESS_COMPLETED",
  });
  expect(
    await studio.run(["artifact", "make", "--source", studio.note]),
  ).toMatchObject({ causeCode: "DOMAIN_PACK_UNREADABLE" });
});

test("a picture keeps the Settings recorded when it was made, not today's", async () => {
  const studio = skeleton();
  const run = await makePicture(studio);
  const path = join(
    studio.stateRoot,
    "catalogue",
    "artifacts",
    `art-${run}.json`,
  );
  const before = readFileSync(path, "utf8");
  const recorded = {
    archetypes: [{ name: "meme-image", version: 1 }],
    packs: [{ reference: "older-pack@3", sha256: "a".repeat(64) }],
    profile: "older",
    values: [],
  };
  const changed = before
    .replace(
      '"packs": []',
      `"packs": [{"reference": "older-pack@3", "sha256": "${"a".repeat(64)}"}]`,
    )
    .replace('"profile": null', '"profile": "older"');
  writeFileSync(path, changed);
  const planned = await planPromoteMeme(studio, `art-${run}`);
  expect(planned.plan).toMatchObject({ data: { settings: recorded } });
  expect(await studio.run(planned.yes)).toMatchObject({
    data: { settings: recorded },
  });
  const kept = studio.fakes.keep.puts[0]?.files.find(
    (file) => file.path === "data/provenance.json",
  );
  expect(JSON.parse(new TextDecoder().decode(kept?.bytes))).toMatchObject({
    settings: recorded,
  });
});

test("audio made beside a picture has the Settings, Job and Keep copy it always had", async () => {
  const alone = skeleton();
  const beside = skeleton();
  await planMeme(beside);
  await makePicture(beside);
  const outcomes = [];
  for (const studio of [alone, beside]) {
    const key = await makePreview(studio, "run-audio");
    const promoted = await studio.run(["artifact", "promote", key]);
    outcomes.push({
      data: promoted.data,
      jobs: studio.fakes.studio.created,
      kept: studio.fakes.keep.puts,
    });
  }
  expect(outcomes[1]).toEqual(outcomes[0]);
});

test("a Keep copy whose read-back fails gives a resume command with --yes that finishes with one copy", async () => {
  const keep = new FakeKeep();
  const studio = skeleton({ keep });
  const run = await makePicture(studio);
  const { yes: argv } = await planPromoteMeme(studio, `art-${run}`);
  const fingerprint = argv[4] ?? "";
  const originalFind = keep.find.bind(keep);
  let findCalls = 0;
  keep.find = (contentHash) => {
    findCalls += 1;
    if (findCalls === 2)
      return Promise.reject(new Error("The Keep Port lost its connection."));
    return originalFind(contentHash);
  };
  const first = await studio.run(argv);
  const expectedResume = `artifact promote art-${run} --yes ${fingerprint}`;
  expect(first).toMatchObject({
    causeCode: "DOMAIN_CHANGE_UNCONFIRMED",
    message: `Promoting art-${run} is not confirmed: The Keep Port lost its connection. To resume it, run ${expectedResume}.`,
    repairAction:
      "Do what the message names first. Only when it names nothing else, run state report to see the change, then run the same artifact promote command with the same key.",
  });
  expect(keep.puts.length).toBe(1);
  const resumePrefix = "To resume it, run ";
  const start = first.message.indexOf(resumePrefix);
  const namedCommand = first.message
    .slice(start + resumePrefix.length)
    .replace(/\.$/, "")
    .split(" ");
  expect(await studio.run(namedCommand)).toMatchObject({
    causeCode: "SUCCESS_COMPLETED",
  });
  expect(keep.puts.length).toBe(1);
});

test("a meme promote without --yes or with a wrong --yes keeps nothing, and --yes on audio is refused", async () => {
  const studio = skeleton();
  const run = await makePicture(studio);
  expect(await studio.run(["artifact", "promote", `art-${run}`])).toMatchObject(
    {
      causeCode: "DOMAIN_YES_MISMATCH",
      transactionState: "unchanged",
      message: `This command promoted and kept nothing for art-${run}: approving a meme requires --yes from artifact promote plan art-${run}.`,
    },
  );
  expect(
    await studio.run([
      "artifact",
      "promote",
      `art-${run}`,
      "--yes",
      "0".repeat(64),
    ]),
  ).toMatchObject({
    causeCode: "DOMAIN_YES_MISMATCH",
    transactionState: "unchanged",
    message: `This command promoted and kept nothing for art-${run}: --yes does not match the Keep copy fingerprint. Run artifact promote plan art-${run} to review it and get a fresh yes.`,
  });
  const audioKey = await makePreview(studio, "run-audio-yes");
  expect(
    await studio.run([
      "artifact",
      "promote",
      audioKey,
      "--yes",
      "0".repeat(64),
    ]),
  ).toMatchObject({
    causeCode: "DOMAIN_YES_UNEXPECTED",
    transactionState: "unchanged",
  });
  expect(studio.fakes.keep.puts).toEqual([]);
});

test.each(["picture", "concept", "joke-note", "provenance"] as const)(
  "changing %s after artifact promote plan makes the old --yes keep nothing",
  async (what) => {
    const studio = skeleton();
    await setTestSpendingCap(studio.stateRoot);
    const { run, yes: makeYes } = await planMeme(studio, {
      ...madeUpConcept,
      why: "The crab has a tiny umbrella",
    });
    expect(await studio.run(makeYes)).toMatchObject({
      causeCode: "SUCCESS_COMPLETED",
    });
    const { yes } = await planPromoteMeme(studio, `art-${run}`);
    const recordPath = join(
      studio.stateRoot,
      "catalogue",
      "artifacts",
      `art-${run}.json`,
    );
    const conceptPath = join(
      studio.stateRoot,
      "catalogue",
      "concepts",
      `art-${run}.json`,
    );
    const record: unknown = JSON.parse(readFileSync(recordPath, "utf8"));
    const provenance: unknown = Reflect.get(Object(record), "provenance");
    if (what === "picture") {
      const nextBytes = new Uint8Array([
        ...readFileSync(imageAt(studio, run, "preview")),
        1,
      ]);
      writeFileSync(imageAt(studio, run, "preview"), nextBytes);
      Reflect.set(Object(record), "imageSha256", sha256Of(nextBytes));
    } else if (what === "concept") {
      const nextConcept = JSON.stringify({
        ...madeUpConcept,
        caption: "High tide, higher hopes",
        why: "The crab has a tiny umbrella",
      });
      writeFileSync(conceptPath, nextConcept);
      Reflect.set(
        Object(provenance),
        "conceptSha256",
        sha256Of(new TextEncoder().encode(nextConcept)),
      );
    } else if (what === "joke-note") {
      const nextConcept = JSON.stringify({
        ...madeUpConcept,
        why: "The umbrella is upside down",
      });
      writeFileSync(conceptPath, nextConcept);
      Reflect.set(
        Object(provenance),
        "conceptSha256",
        sha256Of(new TextEncoder().encode(nextConcept)),
      );
    } else {
      Reflect.set(Object(provenance), "askedBy", "other-person");
    }
    writeFileSync(recordPath, JSON.stringify(record, null, 2));
    expect(await studio.run(yes)).toMatchObject({
      causeCode: "DOMAIN_YES_MISMATCH",
      transactionState: "unchanged",
    });
    expect(studio.fakes.keep.puts).toEqual([]);
    expect(await studio.run(["meme", "look", run])).toMatchObject({
      data: { stage: "preview" },
    });
  },
);

test("a Provenance change before the lock is taken is caught inside the lock and keeps nothing", async () => {
  const keep = new FakeKeep();
  const studio = skeleton({ keep });
  const run = await makePicture(studio);
  const { yes } = await planPromoteMeme(studio, `art-${run}`);
  const recordPath = join(
    studio.stateRoot,
    "catalogue",
    "artifacts",
    `art-${run}.json`,
  );
  const ready = keep.ready.bind(keep);
  keep.ready = async () => {
    keep.ready = ready;
    const before = readFileSync(recordPath, "utf8");
    writeFileSync(
      recordPath,
      before.replace('"askedBy": "me"', '"askedBy": "changed-in-lock"'),
    );
    return ready();
  };
  expect(await studio.run(yes)).toMatchObject({
    causeCode: "DOMAIN_YES_MISMATCH",
    transactionState: "unchanged",
  });
  expect(keep.puts).toEqual([]);
});
