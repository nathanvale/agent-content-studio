import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withSpendingLock } from "../src/spending/lock.ts";
import { FakeImageStudio } from "./support/fakes/image-studio.ts";
import {
  fieldIn,
  planMeme,
  setTestSpendingCap,
  stringListIn,
} from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

const moneyFolder = (stateRoot: string) =>
  join(stateRoot, "catalogue", "spending");

async function stoppedStudio() {
  const fake = new FakeImageStudio({
    kind: "failed",
    causeCode: "server-error",
    message: "made up",
    sent: true,
    paid: "no",
    usage: null,
  });
  const studio = skeleton({ imageStudio: fake });
  await setTestSpendingCap(studio.stateRoot);
  for (let count = 0; count < 3; count += 1)
    await studio.run((await planMeme(studio)).yes);
  return studio;
}

function blockLock(stateRoot: string): void {
  const lock = join(moneyFolder(stateRoot), "spending.lock");
  rmSync(lock);
  mkdirSync(lock);
}

describe("spending commands say what is wrong and change nothing", () => {
  test.each([
    { route: ["spending", "show"] },
    { route: ["spending", "cap", "plan", "--usd", "5"] },
    { route: ["spending", "reset", "plan"] },
    { route: ["spending", "cap", "--usd", "5", "--yes", "0".repeat(64)] },
    { route: ["spending", "reset", "--yes", "0".repeat(64)] },
  ])("a damaged money file stops $route and is named", async ({ route }) => {
    const studio = skeleton();
    await setTestSpendingCap(studio.stateRoot);
    writeFileSync(join(moneyFolder(studio.stateRoot), "spending.json"), "{");
    const answer = await studio.run(route);
    expect(answer.causeCode, answer.message).toBe("DOMAIN_SPENDING_UNREADABLE");
    expect(answer.message).toContain("catalogue/spending/spending.json");
  });

  test.each(["2026-13", "2026-00", "2026-1", "december"])(
    "spending show refuses the month %s and says which form to use",
    async (month) => {
      const answer = await skeleton().run([
        "spending",
        "show",
        "--month",
        month,
      ]);
      expect(answer.causeCode).toBe("DOMAIN_SPENDING_REFUSED");
      expect(answer.message).toContain("YYYY-MM");
    },
  );

  test("spending show gives the month that was asked for", async () => {
    const answer = await skeleton().run([
      "spending",
      "show",
      "--month",
      "2026-11",
    ]);
    expect(fieldIn(answer.data, "month")).toBe("2026-11");
  });

  test("a cap change whose lock cannot be used is refused, names the lock and keeps the old cap", async () => {
    const studio = skeleton();
    await setTestSpendingCap(studio.stateRoot, "1.00");
    const plan = await studio.run(["spending", "cap", "plan", "--usd", "5"]);
    blockLock(studio.stateRoot);
    const answer = await studio.run(stringListIn(plan.data, "yesCommand"));
    expect(answer.causeCode, answer.message).toBe("DOMAIN_SPENDING_UNREADABLE");
    expect(answer.message).toContain("spending.lock");
    const shown = await studio.run(["spending", "show"]);
    expect(fieldIn(shown.data, "capUsd")).toBe("1.00");
  });

  test("a reset whose lock cannot be used is refused, names the lock and keeps the stop", async () => {
    const studio = await stoppedStudio();
    const plan = await studio.run(["spending", "reset", "plan"]);
    blockLock(studio.stateRoot);
    const answer = await studio.run(stringListIn(plan.data, "yesCommand"));
    expect(answer.causeCode, answer.message).toBe("DOMAIN_SPENDING_UNREADABLE");
    expect(answer.message).toContain("spending.lock");
    const shown = await studio.run(["spending", "show"]);
    expect(fieldIn(shown.data, "stopped")).toBe(true);
  });

  test("a cap that cannot be written is not confirmed, says why, and the file on disk stays as it was", async () => {
    const studio = skeleton();
    await setTestSpendingCap(studio.stateRoot, "1.00");
    const file = join(moneyFolder(studio.stateRoot), "spending.json");
    const nearLimit = JSON.stringify({
      version: 1,
      cap: 1_000_000,
      capChanges: Array.from({ length: 120_000 }, () => ({
        at: 0,
        oldCap: null,
        newCap: 1_000_000,
      })),
      resets: [],
      nextOrder: 1,
      runs: [],
    });
    writeFileSync(file, nearLimit);
    const plan = await studio.run(["spending", "cap", "plan", "--usd", "5"]);
    const answer = await studio.run(stringListIn(plan.data, "yesCommand"));
    expect(answer.causeCode, answer.message).toBe("DOMAIN_CHANGE_UNCONFIRMED");
    expect(answer.message).toContain("was not written");
    expect(Bun.hash(readFileSync(file))).toBe(Bun.hash(nearLimit));
  });

  test("a spending folder that cannot be made is refused with the reason", async () => {
    const root = join(testFolder("spend-blocked-"), "catalogue");
    writeFileSync(root, "a file where the folder should be");
    const answer = await withSpendingLock(
      root,
      { now: () => 0, wait: () => Promise.resolve(), timeZone: "UTC" },
      new AbortController().signal,
      () => Promise.resolve({ ok: true, value: "went in" }),
    );
    expect(answer).toMatchObject({
      ok: false,
      causeCode: "DOMAIN_SPENDING_UNREADABLE",
    });
  });
});
