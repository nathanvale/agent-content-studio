import { describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { Catalogue } from "../src/catalogue/catalogue.ts";
import { boundedWait } from "./support/bounded-wait.ts";
import {
  fieldIn,
  makePicture,
  planMeme,
  planPromoteMeme,
  setTestSpendingCap,
  someText,
  textIn,
  textWith,
} from "./support/meme.ts";
import { FakeImageStudio } from "./support/fakes/image-studio.ts";
import { skeleton } from "./support/skeleton.ts";

type Answer = NonNullable<ConstructorParameters<typeof FakeImageStudio>[0]>;

const trouble = {
  causeCode: "made-up-cause",
  message: "The made-up provider stopped",
  sent: true,
} as const;

const answers: readonly (readonly [Answer, string, object])[] = [
  [
    { kind: "in-doubt", ...trouble, paid: "unknown" },
    "DOMAIN_IMAGE_IN_DOUBT",
    {
      message:
        "Run run-test-1 is in doubt: The made-up provider stopped. The request was sent. Nobody knows yet whether it was paid for. It is never sent again. Look at the image Studio's own usage page before you start a new Run with meme make plan.",
      data: {
        state: "in-doubt",
        image: null,
        cost: null,
        cause: { ...trouble, paid: "unknown", repair: someText },
      },
    },
  ],
  [
    {
      kind: "failed",
      ...trouble,
      paid: "yes",
      usage: { usCents: 2.5, costFrom: "usage" },
    },
    "DOMAIN_IMAGE_NOT_DRAWN",
    {
      message:
        "Run run-test-1 failed: The made-up provider stopped. The request was sent. It was paid for. Put that right, then run meme make plan for a new Run.",
      data: {
        state: "failed",
        image: null,
        cost: { kind: "real", usCents: 2.5 },
        cause: { ...trouble, paid: "yes", repair: someText },
      },
    },
  ],
  [
    { kind: "blocked", stage: "input", categories: ["violence"] },
    "DOMAIN_IMAGE_NOT_DRAWN",
    {
      message:
        "The image Studio blocked Run run-test-1: it stopped at the words for violence. The request was sent. Nobody knows yet whether it was paid for. Change the scene in the Concept, then run meme make plan for a new Run.",
      data: {
        state: "blocked",
        image: null,
        cause: { causeCode: "blocked", sent: true, paid: "unknown" },
      },
    },
  ],
  [
    { kind: "blocked", stage: null, categories: [] },
    "DOMAIN_IMAGE_NOT_DRAWN",
    {
      message: textWith("it gave no stage and gave no category"),
      data: { state: "blocked" },
    },
  ],
  [
    { kind: "drawing" },
    "DOMAIN_IMAGE_DRAWING",
    {
      message:
        "Run run-test-1 is being drawn. Run meme look run-test-1 again in a moment.",
      data: { state: "drawing", image: null, cost: null, cause: null },
    },
  ],
  [
    { kind: "not-sent" },
    "DOMAIN_IMAGE_NOT_DRAWN",
    {
      message:
        "Run run-test-1 is waiting: the image Studio has not been asked for this picture. The request was not sent. It was not paid for. Run the same meme make command again to draw it.",
      data: {
        state: "not-sent",
        cause: { causeCode: "not-sent", sent: false, paid: "no" },
      },
    },
  ],
];

describe("each answer of the image Studio has its own message", () => {
  test.each(answers)(
    "%j ends meme make, and meme look says the same later",
    async (answer, causeCode, looked) => {
      const studio = skeleton({ imageStudio: new FakeImageStudio(answer) });
      await setTestSpendingCap(studio.stateRoot);
      const { run, yes } = await planMeme(studio);
      const made = await studio.run(yes);
      expect(made.causeCode).toBe(causeCode);
      if (answer.kind === "drawing")
        expect(made.repairAction).toBe(
          "Run meme look with this Run key until it says not-saved, then run the same meme make command again to save the picture.",
        );
      const look = await studio.run(["meme", "look", run]);
      expect(look.message).toBe(made.message);
      expect(look).toMatchObject({ causeCode: "SUCCESS_UNCHANGED", ...looked });
      expect(await studio.run(["state", "report"])).toMatchObject({
        data: { artifacts: [] },
      });
    },
  );

  test("a refused draw says how to fix it, and the same yes works once it is fixed", async () => {
    const studio = skeleton({
      imageStudio: new FakeImageStudio({
        kind: "refused",
        cause: "The made-up program is not installed",
        repair: "Install it",
      }),
    });
    await setTestSpendingCap(studio.stateRoot);
    const { run, yes } = await planMeme(studio);
    expect(await studio.run(yes)).toMatchObject({
      causeCode: "DOMAIN_IMAGE_NOT_DRAWN",
      message:
        "The image Studio refused Run run-test-1: The made-up program is not installed. The request was not sent. It was not paid for. Install it.",
    });
    expect(await studio.run(["meme", "look", run])).toMatchObject({
      data: { state: "not-sent" },
    });
    studio.fakes.imageStudio.answer = undefined;
    expect(await studio.run(yes)).toMatchObject({
      causeCode: "SUCCESS_COMPLETED",
    });
    expect(studio.fakes.imageStudio.sent.length).toBe(1);
  });

  test("a run in doubt is not sent again by the same yes", async () => {
    const studio = skeleton({
      imageStudio: new FakeImageStudio({
        kind: "in-doubt",
        ...trouble,
        paid: "unknown",
      }),
    });
    await setTestSpendingCap(studio.stateRoot);
    const { yes } = await planMeme(studio);
    await studio.run(yes);
    expect(await studio.run(yes)).toMatchObject({
      causeCode: "DOMAIN_IMAGE_IN_DOUBT",
    });
    expect(studio.fakes.imageStudio.sent.length).toBe(1);
  });

  test("a run looked up while its picture is drawn says drawing", async () => {
    const studio = skeleton();
    await setTestSpendingCap(studio.stateRoot);
    const { run, yes } = await planMeme(studio);
    const held = studio.fakes.imageStudio.holdNextDraw();
    const making = studio.run(yes);
    await boundedWait([held.reached], {
      limitMilliseconds: 5000,
      what: "the picture to be sent",
    });
    const look = await studio.run(["meme", "look", run]);
    held.release();
    expect(look).toMatchObject({
      causeCode: "SUCCESS_UNCHANGED",
      message:
        "Run run-test-1 is being drawn. Run meme look run-test-1 again in a moment.",
      data: { state: "drawing", image: null, cost: null, cause: null },
    });
    expect(await making).toMatchObject({ causeCode: "SUCCESS_COMPLETED" });
  });
});

test("a drawn picture that could not be saved says so, and the same yes saves it without sending again", async () => {
  const studio = skeleton();
  await setTestSpendingCap(studio.stateRoot);
  const { run, yes } = await planMeme(studio);
  const path = join(
    studio.stateRoot,
    "catalogue",
    "artifacts",
    `art-${run}.preview.png`,
  );
  studio.fakes.imageStudio.onSend = () => {
    mkdirSync(path, { recursive: true });
  };
  expect(await studio.run(yes)).toMatchObject({
    causeCode: "DOMAIN_CHANGE_UNCONFIRMED",
  });
  expect(await studio.run(["meme", "look", run])).toMatchObject({
    message:
      "Run run-test-1 is drawn: its picture is not saved in user state yet. The request was sent. It was paid for. Run the same meme make command again to save it; the request is not sent twice.",
    data: {
      state: "not-saved",
      image: null,
      cost: { kind: "real", usCents: 6.4 },
      cause: { causeCode: "not-saved" },
    },
  });
  rmdirSync(path);
  expect(await studio.run(yes)).toMatchObject({
    causeCode: "SUCCESS_COMPLETED",
  });
  expect(studio.fakes.imageStudio.sent.length).toBe(1);
});

test("look refuses a Run nobody started and a Run key of the wrong shape", async () => {
  const studio = skeleton();
  await makePicture(studio);
  expect(await studio.run(["meme", "look", "run-none"])).toMatchObject({
    causeCode: "DOMAIN_RUN_UNKNOWN",
  });
  expect(await studio.run(["meme", "look", "Not A Run"])).toMatchObject({
    causeCode: "DOMAIN_RUN_KEY_INVALID",
  });
});

test("meme look keeps one consistent stage between top-level data and tries when approval lands during listing", async () => {
  const studio = skeleton();
  const run = await makePicture(studio);
  const { yes: promoteYes } = await planPromoteMeme(studio, `art-${run}`);
  let promotedDuringList = false;
  const spy = spyOn(Catalogue.prototype, "folderNames").mockImplementation(
    async function (this: Catalogue, folder) {
      if (!promotedDuringList && folder === "runs") {
        promotedDuringList = true;
        spy.mockRestore();
        const promoted = await studio.run(promoteYes);
        expect(promoted.causeCode).toBe("SUCCESS_COMPLETED");
      }
      return this.folderNames(folder);
    },
  );
  try {
    const look = await studio.run(["meme", "look", run]);
    expect(promotedDuringList).toBe(true);
    expect(look.causeCode).toBe("SUCCESS_UNCHANGED");
    expect(textIn(look.data, "stage")).toBe("final");
    expect(fieldIn(look.data, "tries")).toEqual([
      {
        number: 1,
        run,
        saved: "final",
        image: textIn(look.data, "image"),
      },
    ]);
  } finally {
    spy.mockRestore();
  }
});

test("a refusal that leaves the Run in doubt still tells the person how to put it right", async () => {
  const imageStudio = new FakeImageStudio({
    kind: "refused",
    cause: "The made-up lock is damaged, so this command sent nothing.",
    repair: "Delete the made-up lock, then run the same command again.",
  });
  imageStudio.look = () =>
    Promise.resolve({
      kind: "in-doubt",
      causeCode: "lock-unusable",
      message: "The made-up lock is damaged. Delete the made-up lock.",
      sent: "unknown",
      paid: "unknown",
    });
  const studio = skeleton({ imageStudio });
  await setTestSpendingCap(studio.stateRoot);
  const { run, yes } = await planMeme(studio);
  const made = await studio.run(yes);
  expect(made).toMatchObject({ causeCode: "DOMAIN_CHANGE_UNCONFIRMED" });
  expect(JSON.stringify(made)).toContain("Delete the made-up lock");
  const looked = await studio.run(["meme", "look", run]);
  expect(JSON.stringify(looked)).toContain("Delete the made-up lock");
  expect(JSON.stringify(looked)).not.toContain("never sent again");
});
