import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makePicture, planMeme, textWith } from "./support/meme.ts";
import { makePreview, skeleton } from "./support/skeleton.ts";

const catalogueOf = (studio: ReturnType<typeof skeleton>) =>
  join(studio.stateRoot, "catalogue");

describe("a stored meme record that this release did not write is refused", () => {
  test.each([
    ["a cost with no end", "artifacts/art-run-test-1", "6.4", "1e400"],
    [
      "an unknown field in the Run",
      "runs/run-test-1",
      '"askedBy":',
      '"extra":1,"askedBy":',
    ],
    [
      "an unknown field in the meme image",
      "artifacts/art-run-test-1",
      '"pictureSha256":',
      '"extra":1,"pictureSha256":',
    ],
    [
      "an unknown field in the Provenance",
      "artifacts/art-run-test-1",
      '"conceptSha256":',
      '"extra":1,"conceptSha256":',
    ],
    [
      "an unknown field in what was sent",
      "artifacts/art-run-test-1",
      '"quality":',
      '"extra":1,"quality":',
    ],
  ])("%s", async (_, name, written, changed) => {
    const studio = skeleton();
    const run = await makePicture(studio);
    const path = join(catalogueOf(studio), `${name}.json`);
    const before = readFileSync(path, "utf8");
    expect(before.split(written).length).toBe(2);
    expect(await studio.run(["meme", "look", run])).toMatchObject({
      causeCode: "SUCCESS_UNCHANGED",
    });
    writeFileSync(path, before.replace(written, changed));
    expect(await studio.run(["meme", "look", run])).toMatchObject({
      causeCode: "DOMAIN_STATE_UNREADABLE",
      data: null,
    });
  });

  test("an audio record with an unknown field still reads as it did", async () => {
    const studio = skeleton();
    const key = await makePreview(studio, "run-audio");
    const path = join(catalogueOf(studio), "artifacts", `${key}.json`);
    const before = readFileSync(path, "utf8");
    writeFileSync(path, before.replace('"stage":', '"extra":1,"stage":'));
    expect(readFileSync(path, "utf8")).not.toBe(before);
    expect(
      await studio.run(["artifact", "promote", "plan", key]),
    ).toMatchObject({ causeCode: "SUCCESS_UNCHANGED" });
  });
});

describe("look never calls a Run done when its saved picture is not there", () => {
  const damage: readonly (readonly [string, (path: string) => void])[] = [
    ["missing", (path) => rmSync(path)],
    [
      "unreadable",
      (path) => {
        rmSync(path);
        mkdirSync(path);
      },
    ],
    ["changed", (path) => writeFileSync(path, "changed")],
  ];
  const stages = ["preview", "final"] as const;
  test.each(
    stages.flatMap((stage) =>
      damage.map(([what, harm]) => [stage, what, harm] as const),
    ),
  )("a %s picture that is %s", async (stage, _, harm) => {
    const studio = skeleton();
    const run = await makePicture(studio);
    if (stage === "final")
      await studio.run(["artifact", "promote", `art-${run}`]);
    harm(join(catalogueOf(studio), "artifacts", `art-${run}.${stage}.png`));
    expect(await studio.run(["meme", "look", run])).toMatchObject({
      causeCode: "DOMAIN_STATE_UNREADABLE",
      data: null,
      message: `The picture of art-${run} cannot be read from user state, or it changed after it was saved. Restore it, or start a new Run with meme make plan.`,
    });
  });
});

test("audio make names an unreadable Run record instead of calling it a meme Run, and stops before the Studio", async () => {
  const studio = skeleton();
  const folder = join(catalogueOf(studio), "runs");
  mkdirSync(folder, { recursive: true });
  const path = join(folder, "run-torn.json");
  writeFileSync(path, "{ torn");
  expect(
    await studio.run([
      "artifact",
      "make",
      "--source",
      studio.note,
      "--run",
      "run-torn",
    ]),
  ).toMatchObject({
    causeCode: "DOMAIN_STATE_UNREADABLE",
    message: textWith("run-torn.json"),
  });
  expect(readFileSync(path, "utf8")).toBe("{ torn");
  expect(studio.fakes.studio.calls).toEqual([]);
});

test("a wrong Run key in a meme command is repaired with the key from meme make plan", async () => {
  const studio = skeleton();
  const { path, fingerprint } = await planMeme(studio);
  const wrong = "Not A Run";
  for (const argv of [
    ["meme", "look", wrong],
    ["meme", "make", "--concept", path, "--run", wrong, "--yes", fingerprint],
  ])
    expect(await studio.run(argv)).toMatchObject({
      causeCode: "DOMAIN_RUN_KEY_INVALID",
      message:
        'The Run key "Not A Run" is not 3 to 64 lower-case letters, digits or dashes. Use the Run key that meme make plan gave.',
      repairAction: "Pass the Run key that meme make plan gave.",
    });
});
