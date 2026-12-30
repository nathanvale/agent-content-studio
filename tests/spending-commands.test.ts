import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { FakeImageStudio } from "./support/fakes/image-studio.ts";
import { fieldIn, planMeme, textIn } from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";

async function setCapThroughCli(
  studio: ReturnType<typeof skeleton>,
  usd: string,
) {
  const plan = await studio.run(["spending", "cap", "plan", "--usd", usd]);
  expect(plan.causeCode, plan.message).toBe("SUCCESS_UNCHANGED");
  const yes = fieldIn(plan.data, "yesCommand");
  if (!Array.isArray(yes)) throw new Error("Missing yesCommand");
  const applied = await studio.run(yes.map(String));
  expect(applied.causeCode, applied.message).toBe("SUCCESS_COMPLETED");
  return { plan, applied };
}

describe("spending commands and preview failure", () => {
  test("promise 15: meme make plan digest is unchanged from BASE", async () => {
    const baseDigest =
      "be99224613dd8a7c730b06efd7740221f4cee8128a458e8e3eb614ccfb9e9221";
    const studio = skeleton({ initialNow: Date.UTC(2026, 11, 15, 12, 0, 0) });
    const withoutCap = await planMeme(studio);
    expect(withoutCap.fingerprint).toBe(baseDigest);
    const studio2 = skeleton({ initialNow: Date.UTC(2026, 11, 15, 12, 0, 0) });
    await setCapThroughCli(studio2, "0.08");
    const withCap = await planMeme(studio2);
    expect(withCap.fingerprint).toBe(baseDigest);
  });

  test("promise 16: cap change and reset record old and new values, and wrong yes changes nothing", async () => {
    const studio = skeleton({ initialNow: Date.UTC(2026, 11, 15, 12, 0, 0) });
    const p1 = await studio.run(["spending", "cap", "plan", "--usd", "1.00"]);
    expect(p1.causeCode).toBe("SUCCESS_UNCHANGED");
    const fp1 = textIn(p1.data, "fingerprint");

    const wrongAmount = await studio.run([
      "spending",
      "cap",
      "--usd",
      "2.00",
      "--yes",
      fp1,
    ]);
    expect(wrongAmount.causeCode).toBe("DOMAIN_YES_MISMATCH");

    await setCapThroughCli(studio, "1.00");
    await setCapThroughCli(studio, "2.50");

    const raw: unknown = JSON.parse(
      readFileSync(
        join(studio.stateRoot, "catalogue", "spending", "spending.json"),
        "utf8",
      ),
    );
    expect(fieldIn(raw, "cap")).toBe(2_500_000);
    const changes = fieldIn(raw, "capChanges");
    expect(Array.isArray(changes)).toBe(true);
    if (Array.isArray(changes)) {
      expect(
        changes.map((c) => [fieldIn(c, "oldCap"), fieldIn(c, "newCap")]),
      ).toEqual([
        [null, 1_000_000],
        [1_000_000, 2_500_000],
      ]);
    }
  });

  test("saving Preview failure after draw still settles the cost", async () => {
    const fake = new FakeImageStudio();
    const studio = skeleton({
      imageStudio: fake,
      initialNow: Date.UTC(2026, 11, 15, 12, 0, 0),
    });
    await setCapThroughCli(studio, "5.00");
    const { yes } = await planMeme(studio);
    const artifactsDir = join(studio.stateRoot, "catalogue", "artifacts");
    mkdirSync(artifactsDir, { recursive: true });
    chmodSync(artifactsDir, 0o500);
    try {
      const res = await studio.run(yes);
      expect(res.causeCode).not.toBe("SUCCESS_COMPLETED");
    } finally {
      chmodSync(artifactsDir, 0o700);
    }
    const shown = await studio.run(["spending", "show"]);
    expect(shown.causeCode).toBe("SUCCESS_UNCHANGED");
    expect(fieldIn(shown.data, "spentUsCents")).toBe(6.4);
    expect(fieldIn(shown.data, "heldUsCents")).toBe(0);
  });
});
