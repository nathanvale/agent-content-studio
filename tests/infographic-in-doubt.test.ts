import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { infographicMakeProcessPath } from "./support/infographic-make-process.ts";
import { outlineStudio } from "./support/infographic.ts";
import { setTestSpendingCap } from "./support/meme.ts";

async function paidStudio() {
  const studio = outlineStudio();
  await setTestSpendingCap(studio.stateRoot);
  const command = await studio.yes();
  const killedAt = (moment: string) => {
    const child = Bun.spawnSync([
      process.execPath,
      infographicMakeProcessPath,
      studio.stateRoot,
      moment,
      "run-test-1",
      ...command,
    ]);
    expect(child.signalCode).toBe("SIGKILL");
  };
  return {
    ...studio,
    killedAt,
    make: () => studio.run(command),
    total: async () =>
      /total ([0-9.]+) US cents/.exec(
        (await studio.run(["spending", "show"])).message,
      )?.[1],
    preview: join(
      studio.stateRoot,
      "catalogue/artifacts/art-run-test-1.preview.png",
    ),
    held: join(studio.stateRoot, "catalogue/sent/run-test-1.1.picture.png"),
  };
}

type Paid = Awaited<ReturnType<typeof paidStudio>>;

async function expectStillOpen(studio: Paid, total = "7") {
  const looked = await studio.make();
  expect(looked.causeCode).toBe("DOMAIN_IMAGE_IN_DOUBT");
  expect(looked.message).toContain(
    "which does not list it. It may list it late",
  );
  expect(looked.message).toContain("The request is never sent again.");
  expect(looked.message).toContain(
    "Try the same command again at any time; it only looks.",
  );
  expect(await studio.total()).toBe(total);
  expect(studio.drawing.sent).toEqual([]);
  expect(existsSync(studio.preview)).toBe(false);
}

async function expectSaved(studio: Paid) {
  expect((await studio.make()).causeCode).toBe("SUCCESS_COMPLETED");
  expect(readFileSync(studio.preview)).toEqual(
    Buffer.from(studio.drawing.image),
  );
  expect(await studio.total()).toBe("6.5");
  expect(studio.drawing.sent).toEqual([]);
}

describe("a Studio that lists a paid picture late", () => {
  test("the picture is saved on whichever look first lists it, even with a kill during each look before", async () => {
    for (const emptyLooks of [0, 1, 2, 3]) {
      const studio = await paidStudio();
      studio.killedAt("after");
      for (let look = 0; look < emptyLooks; look += 1) {
        await expectStillOpen(studio);
        studio.killedAt("looking");
      }
      studio.drawing.finish("run-test-1");
      await expectSaved(studio);
    }
  }, 30_000);

  test("a picture that is never listed stays open with its cost held, and is never asked for again", async () => {
    const studio = await paidStudio();
    studio.killedAt("after");
    for (let look = 0; look < 5; look += 1) await expectStillOpen(studio);
  });

  test("the next paid picture first settles the cost of one that is listed since", async () => {
    const studio = await paidStudio();
    studio.killedAt("after");
    expect(await studio.total()).toBe("7");
    studio.drawing.finish("run-test-1");
    const next = await studio.run(await studio.yes());
    expect(next.causeCode).toBe("SUCCESS_COMPLETED");
    expect(await studio.total()).toBe("13");
    expect(studio.drawing.sent).toHaveLength(1);
  });
});

describe("a picture that arrived before the command was killed", () => {
  test.each(["received", "half-saved"])(
    "killed when %s, the next command saves it although the Studio never lists it",
    async (moment) => {
      const studio = await paidStudio();
      studio.killedAt(moment);
      expect(existsSync(studio.held)).toBe(true);
      expect(existsSync(studio.preview)).toBe(false);
      await expectSaved(studio);
      expect(studio.drawing.looks).toEqual([]);
    },
  );

  test("a damaged or half-written copy is never used, and the Run stays open until the Studio lists it", async () => {
    const studio = await paidStudio();
    studio.killedAt("received");
    const about = studio.held.replace(/png$/, "json");
    const good = readFileSync(about, "utf8");
    for (const damaged of [
      good.replace(/"imageSha256": "[0-9a-f]{8}/, '"imageSha256": "00000000'),
      good.replace("6.5", "-1"),
      good.replace("{", '{ "extra": 1,'),
    ]) {
      expect(damaged).not.toBe(good);
      writeFileSync(about, damaged);
      await expectStillOpen(studio, "6.5");
    }
    rmSync(about);
    await expectStillOpen(studio, "6.5");
    studio.drawing.finish("run-test-1");
    await expectSaved(studio);
  });

  test("a picture in hand is still saved when its first copy cannot be written", async () => {
    const studio = await paidStudio();
    studio.drawing.onSend = () => {
      mkdirSync(studio.held);
    };
    const made = await studio.make();
    expect(made.causeCode).toBe("SUCCESS_COMPLETED");
    expect(made.message).toContain(
      "The Preview is saved, but its first copy beside the sent record was not (",
    );
    expect(readFileSync(studio.preview)).toEqual(
      Buffer.from(studio.drawing.image),
    );
    expect(await studio.total()).toBe("6.5");
    expect(studio.drawing.sent).toHaveLength(1);
  });
});
