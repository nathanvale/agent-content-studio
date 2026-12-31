import { expect, test } from "bun:test";
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { noClearAnswer } from "./support/fakes/image-studio.ts";
import {
  completeHandInRun,
  fieldIn,
  handInFlags,
  madeUpConcept,
  makeHandInStudio,
  planMeme,
  setTestSpendingCap,
  textIn,
  writeConcept,
} from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";

test("a handed-in picture costs nothing, so its Plan and its make never mention spending, even when the money file is damaged", async () => {
  const studio = makeHandInStudio();
  try {
    const spending = join(studio.stateRoot, "catalogue", "spending");
    mkdirSync(spending, { recursive: true });
    writeFileSync(join(spending, "spending.json"), "{");
    const { plan, yes } = await planMeme(studio, madeUpConcept, handInFlags);
    expect(plan.message).not.toContain("Spending");
    expect(fieldIn(plan.data, "spending")).toBeUndefined();
    const made = await completeHandInRun(
      studio,
      yes,
      textIn(plan.data, "path"),
      7,
    );
    expect(made.message).not.toContain("Spending");
  } finally {
    rmSync(studio.home, { recursive: true });
  }
});

test.each([
  ["1024x1024", "0.04", "0.05"],
  ["1024x1536", "0.06", "0.07"],
  ["1536x1024", "0.05", "0.06"],
])(
  "a %s picture is held at the cost of its own size: refused at a cap of $%s, drawn at $%s",
  async (size, under, exact) => {
    const studio = skeleton();
    try {
      const { yes } = await planMeme(studio, { ...madeUpConcept, size });
      await setTestSpendingCap(studio.stateRoot, under);
      expect((await studio.run(yes)).causeCode).toBe("DOMAIN_SPENDING_REFUSED");
      expect(studio.fakes.imageStudio.sent).toEqual([]);
      await setTestSpendingCap(studio.stateRoot, exact);
      expect((await studio.run(yes)).causeCode).toBe("SUCCESS_COMPLETED");
    } finally {
      rmSync(studio.home, { recursive: true });
    }
  },
);

test("a Plan with several Concepts is judged by the dearest one, whichever comes first", async () => {
  const studio = skeleton();
  try {
    await setTestSpendingCap(studio.stateRoot, "0.06");
    const plan = (...sizes: readonly string[]) =>
      studio.run([
        "meme",
        "make",
        "plan",
        ...sizes.flatMap((size, index) => {
          const from = writeConcept(studio, {
            ...madeUpConcept,
            size,
            ...(index === 0 ? { new: true } : {}),
          });
          const path = join(studio.home, `concept-${String(index)}.json`);
          copyFileSync(from, path);
          return ["--concept", path];
        }),
      ]);
    const refusedBy = async (...sizes: readonly string[]) =>
      fieldIn(fieldIn((await plan(...sizes)).data, "spending"), "wouldRefuse");
    expect(await refusedBy("1024x1024", "1024x1536")).toContain("7 US cents");
    expect(await refusedBy("1024x1536", "1024x1024")).toContain("7 US cents");
    expect(await refusedBy("1024x1024", "1536x1024")).toBeNull();
  } finally {
    rmSync(studio.home, { recursive: true });
  }
});

test("a rerun the Studio refuses still counts the cost of the first request while that one is in doubt", async () => {
  const studio = skeleton();
  const { imageStudio } = studio.fakes;
  try {
    await setTestSpendingCap(studio.stateRoot);
    const { yes } = await planMeme(studio);
    const heldCents = async () =>
      fieldIn((await studio.run(["spending", "show"])).data, "heldUsCents");
    imageStudio.draw = () => Promise.resolve({ kind: "drawing" });
    await studio.run(yes);
    expect(await heldCents()).toBe(7);
    let refusals = 0;
    imageStudio.look = () =>
      Promise.resolve({ ...noClearAnswer, sent: "unknown" });
    imageStudio.draw = () => {
      refusals += 1;
      return Promise.resolve({
        kind: "refused",
        cause: "Another picture command is at work",
        repair: "Wait for it to finish",
      });
    };
    await studio.run(yes);
    expect(refusals).toBe(1);
    expect(await heldCents()).toBe(7);
  } finally {
    rmSync(studio.home, { recursive: true });
  }
});
