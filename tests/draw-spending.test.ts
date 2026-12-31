import { expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  completeHandInRun,
  fieldIn,
  handInFlags,
  madeUpConcept,
  makeHandInStudio,
  planMeme,
  textIn,
} from "./support/meme.ts";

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
