import { describe, expect, test } from "bun:test";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FakeImageStudio } from "./support/fakes/image-studio.ts";
import {
  fieldIn,
  madeUpConcept,
  planMeme,
  setTestSpendingCap,
  stringListIn,
} from "./support/meme.ts";
import { pictureProgramSetup } from "./support/picture-program-setup.ts";
import { skeleton } from "./support/skeleton.ts";

const madeUpFailure = {
  kind: "failed",
  causeCode: "server-error",
  message: "made up",
  sent: true,
  paid: "no",
  usage: null,
} as const;

function programStudio() {
  const setup = pictureProgramSetup();
  const port = setup.studio;
  const studio = skeleton({ imageStudioPort: () => port });
  return { setup, studio };
}

async function shown(studio: ReturnType<typeof skeleton>, field: string) {
  return fieldIn((await studio.run(["spending", "show"])).data, field);
}

async function resetNow(studio: ReturnType<typeof skeleton>) {
  const plan = await studio.run(["spending", "reset", "plan"]);
  expect(plan.causeCode, plan.message).toBe("SUCCESS_UNCHANGED");
  const done = await studio.run(stringListIn(plan.data, "yesCommand"));
  expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
  return plan;
}

async function interruptedBeforeSending(
  studio: ReturnType<typeof skeleton>,
  fake: FakeImageStudio,
) {
  const planned = await planMeme(studio);
  const realDraw = fake.draw.bind(fake);
  fake.draw = () => Promise.reject(new Error("made-up crash before sending"));
  await studio.run(planned.yes);
  fake.draw = realDraw;
  return planned;
}

describe("an unsure answer is never taken for a picture that was sent", () => {
  test.each(["command.lock", "program.lock"])(
    "an empty %s left by a crash does not let a picture past a missing cap",
    async (name) => {
      const { setup, studio } = programStudio();
      writeFileSync(join(setup.picturesFolder, name), "", { mode: 0o600 });
      const made = await studio.run((await planMeme(studio)).yes);
      expect(made.causeCode, made.message).toBe("DOMAIN_SPENDING_REFUSED");
      expect(setup.requests()).toBe(0);
    },
  );

  test("a pictures folder the Studio refuses costs nothing, however often it is tried", async () => {
    const { setup, studio } = programStudio();
    await setTestSpendingCap(studio.stateRoot);
    chmodSync(setup.picturesFolder, 0o755);
    for (let count = 0; count < 4; count += 1)
      await studio.run((await planMeme(studio)).yes);
    expect(setup.requests()).toBe(0);
    expect(await shown(studio, "totalUsCents")).toBe(0);
    expect(await shown(studio, "dayCount")).toBe(0);
    expect(await shown(studio, "stopped")).toBe(false);
  });

  test("a request left waiting by a crash is not sent by a rerun while pictures are stopped", async () => {
    const fake = new FakeImageStudio();
    const studio = skeleton({ imageStudio: fake });
    await setTestSpendingCap(studio.stateRoot);
    const left = await interruptedBeforeSending(studio, fake);
    fake.answer = madeUpFailure;
    for (let count = 0; count < 3; count += 1)
      await studio.run((await planMeme(studio)).yes);
    const realLook = fake.look.bind(fake);
    fake.look = (run) =>
      run.text === left.run
        ? Promise.resolve({ kind: "drawing" })
        : realLook(run);
    const sentBefore = fake.sent.length;
    const again = await studio.run(left.yes);
    expect(again.causeCode, again.message).toBe("DOMAIN_SPENDING_REFUSED");
    expect(fake.sent.length).toBe(sentBefore);
  });
});

describe("one picture at a time after a reset", () => {
  async function afterReset() {
    const fake = new FakeImageStudio();
    const studio = skeleton({ imageStudio: fake });
    await setTestSpendingCap(studio.stateRoot);
    return { fake, studio };
  }
  async function failThree(
    studio: ReturnType<typeof skeleton>,
    fake: FakeImageStudio,
  ) {
    fake.answer = madeUpFailure;
    for (let count = 0; count < 3; count += 1)
      await studio.run((await planMeme(studio)).yes);
  }

  test("a trial that was cut off can be left behind with a yes, and its cost stays counted", async () => {
    const { fake, studio } = await afterReset();
    await failThree(studio, fake);
    await resetNow(studio);
    fake.answer = undefined;
    const left = await interruptedBeforeSending(studio, fake);
    const next = { ...madeUpConcept, caption: "A different caption" };
    const refused = await studio.run((await planMeme(studio, next)).yes);
    expect(refused.causeCode).toBe("DOMAIN_SPENDING_REFUSED");
    expect(refused.message).toContain(left.run);
    expect(refused.message).toContain("spending reset plan");

    const plan = await resetNow(studio);
    expect(plan.message).toContain(left.run);
    expect(plan.message).toContain("not finished");
    expect(await shown(studio, "heldUsCents")).toBe(7);
    const made = await studio.run((await planMeme(studio, next)).yes);
    expect(made.causeCode, made.message).toBe("SUCCESS_COMPLETED");
  });

  test("the yes for a trial that was cut off does not reset a stop that came later", async () => {
    const { fake, studio } = await afterReset();
    await failThree(studio, fake);
    await resetNow(studio);
    const left = await interruptedBeforeSending(studio, fake);
    const plan = await studio.run(["spending", "reset", "plan"]);
    await studio.run(left.yes);
    expect(await shown(studio, "stopped")).toBe(true);
    const late = await studio.run(stringListIn(plan.data, "yesCommand"));
    expect(late.causeCode).toBe("DOMAIN_YES_MISMATCH");
    expect(await shown(studio, "stopped")).toBe(true);
  });

  test("a Run left open from before the reset counts as the one trial when it runs again", async () => {
    const { fake, studio } = await afterReset();
    const first = await interruptedBeforeSending(studio, fake);
    const second = await interruptedBeforeSending(studio, fake);
    await failThree(studio, fake);
    await resetNow(studio);
    const sentBefore = fake.sent.length;
    await studio.run(first.yes);
    expect(await shown(studio, "stopped")).toBe(true);
    const later = await studio.run(second.yes);
    expect(later.causeCode, later.message).toBe("DOMAIN_SPENDING_REFUSED");
    expect(fake.sent.length).toBe(sentBefore + 1);
  });
});
