import { expect, test } from "bun:test";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makePicture, planMeme, textWith } from "./support/meme.ts";
import { FakeKeep } from "./support/fakes/keep.ts";
import { makePreview, skeleton } from "./support/skeleton.ts";

const pictureAt = (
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
  const before = readFileSync(pictureAt(studio, second, "preview"));
  const callsBefore = [...studio.fakes.imageStudio.calls];
  expect(
    await studio.run(["artifact", "promote", "plan", `art-${second}`]),
  ).toMatchObject({
    message: `Plan: art-${second} becomes final exactly as it is, with nothing sent to a Studio, then the Keep Port keeps its copy.`,
    data: { studioCalls: [], quota: { studioJobs: 0 } },
  });
  expect(
    await studio.run(["artifact", "promote", `art-${second}`]),
  ).toMatchObject({ causeCode: "SUCCESS_COMPLETED" });
  expect(readFileSync(pictureAt(studio, second, "final"))).toEqual(before);
  expect({
    pictures: studio.fakes.imageStudio.calls,
    jobs: studio.fakes.studio.calls,
    keepPuts: studio.fakes.keep.puts.length,
  }).toEqual({ pictures: callsBefore, jobs: [], keepPuts: 1 });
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
  const argv = ["artifact", "promote", `art-${run}`];
  await studio.run(argv);
  expect(await studio.run(argv)).toMatchObject({
    causeCode: "DOMAIN_PICTURE_FINAL",
    repairAction:
      "Use the picture as it is, or run meme make plan to start another.",
  });
  expect(studio.fakes.keep.puts.length).toBe(1);
});

test("a picture that another command makes final first is refused, and one copy is kept", async () => {
  const keep = new FakeKeep();
  const studio = skeleton({ keep });
  const run = await makePicture(studio);
  const argv = ["artifact", "promote", `art-${run}`];
  const ready = keep.ready.bind(keep);
  const other: string[] = [];
  keep.ready = async () => {
    keep.ready = ready;
    other.push((await studio.run(argv)).causeCode);
    return ready();
  };
  expect(await studio.run(argv)).toMatchObject({
    causeCode: "DOMAIN_PICTURE_FINAL",
    message: `art-${run} became final while this command waited for its lock.`,
  });
  expect(other).toEqual(["SUCCESS_COMPLETED"]);
  expect(keep.puts.length).toBe(1);
});

test("a picture that changed after it was saved is refused, and nothing is kept", async () => {
  const studio = skeleton();
  const run = await makePicture(studio);
  writeFileSync(pictureAt(studio, run, "preview"), "changed");
  expect(await studio.run(["artifact", "promote", `art-${run}`])).toMatchObject(
    {
      causeCode: "DOMAIN_STATE_UNREADABLE",
      message: textWith(`The picture of art-${run}`),
    },
  );
  expect(studio.fakes.keep.puts).toEqual([]);
});

test("a Concept that changed after it was saved is refused, and nothing is kept", async () => {
  const studio = skeleton();
  const run = await makePicture(studio);
  writeFileSync(
    join(studio.stateRoot, "catalogue", "concepts", `art-${run}.json`),
    "{}",
  );
  expect(await studio.run(["artifact", "promote", `art-${run}`])).toMatchObject(
    {
      causeCode: "DOMAIN_STATE_UNREADABLE",
      message: textWith(`The Concept of art-${run}`),
    },
  );
  expect(studio.fakes.keep.puts).toEqual([]);
});

test("a rerun that waits while its picture becomes final cannot turn it back into a Preview", async () => {
  const studio = skeleton();
  const { run, yes } = await planMeme(studio);
  await studio.run(yes);
  await studio.run(["artifact", "promote", `art-${run}`]);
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
    message: `Run ${run} already has its picture.`,
  });
  expect(order).toEqual([
    "the rerun saw no picture",
    "the picture became final",
  ]);
  expect(studio.fakes.imageStudio.calls).toEqual(callsBefore);
});

test("a Keep Port that fails leaves the picture a Preview, and approving again keeps one copy", async () => {
  const studio = skeleton({ keep: new FakeKeep({ rateLimitPuts: 1 }) });
  const run = await makePicture(studio);
  const argv = ["artifact", "promote", `art-${run}`];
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
  await studio.run(["artifact", "promote", `art-${run}`]);
  for (const argv of tries) results.push(await studio.run(argv));
  expect(results.map((result) => result.causeCode)).toEqual(
    results.map(() => "DOMAIN_ARTIFACT_NOT_AUDIO"),
  );
  expect(studio.fakes.publish.published).toEqual([]);
});

test("a picture reads no audio Pack, and audio still does", async () => {
  const studio = skeleton({ packs: [{ packFormat: 99 }] });
  const run = await makePicture(studio);
  expect(await studio.run(["artifact", "promote", `art-${run}`])).toMatchObject(
    { causeCode: "SUCCESS_COMPLETED" },
  );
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
    archetype: "meme-image",
    packReferences: ["older-pack@3"],
    profile: "older",
    values: [],
  };
  const changed = before
    .replace('"packReferences": []', '"packReferences": ["older-pack@3"]')
    .replace('"profile": null', '"profile": "older"');
  writeFileSync(path, changed);
  for (const argv of [
    ["artifact", "promote", "plan", `art-${run}`],
    ["artifact", "promote", `art-${run}`],
  ])
    expect(await studio.run(argv)).toMatchObject({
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
