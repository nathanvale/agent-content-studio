import { formatCostCents } from "../src/spending/rules.ts";
import { describe, expect, test } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RunKey } from "../src/artifact/rules.ts";
import { Catalogue } from "../src/catalogue/catalogue.ts";
import type { RunRecord } from "../src/catalogue/run-record.ts";
import { changeSpendingCap } from "../src/spending/change.ts";
import { centsToCost, parseCapCost } from "../src/spending/cost.ts";
import {
  readSpendingMonth,
  reserveSpending,
  settleSpending,
} from "../src/spending/store.ts";
import { fieldIn } from "./support/meme.ts";
import { testFolder } from "./support/test-folder.ts";

function makeClock(initialMs: number, timeZone = "UTC") {
  let current = initialMs;
  return {
    now: () => current,
    wait: (ms: number) => {
      current += ms;
      return Promise.resolve();
    },
    timeZone,
    set: (nextMs: number) => {
      current = nextMs;
    },
    advance: (deltaMs: number) => {
      current += deltaMs;
    },
  };
}

function makeRunKey(name: string): RunKey {
  const parsed = RunKey.parse(name);
  if (!parsed.ok) throw new Error(`Bad run key ${name}`);
  return parsed.value;
}

async function seedRunRecord(
  catalogue: Catalogue,
  run: string,
  askedBy = "me",
): Promise<RunRecord> {
  const record: RunRecord = {
    kind: "active",
    run: makeRunKey(run),
    requestSha256: "a".repeat(64),
    askedBy,
    imageStudio: { kind: "studio", studio: "fake-image-studio" },
  };
  await catalogue.createRun(record);
  return record;
}

class CrashAfterRunWriteCatalogue extends Catalogue {
  crashOnce = false;
  onBeforeRunWrite: (() => void) | undefined;
  override async writeRun(record: RunRecord): Promise<void> {
    this.onBeforeRunWrite?.();
    await super.writeRun(record);
    if (this.crashOnce) {
      this.crashOnce = false;
      throw new Error("simulated crash between writes");
    }
  }
}

describe("spending rules and store", () => {
  test("promise 1: refuses when no cap is set and never suggests a figure", async () => {
    const root = testFolder("spend-p1-");
    const catalogue = new Catalogue(join(root, "catalogue"));
    const clock = makeClock(Date.UTC(2026, 11, 15, 12, 0, 0));
    await seedRunRecord(catalogue, "run-p1-one");
    const reserved = await reserveSpending({
      catalogue,
      clock,
      signal: new AbortController().signal,
      run: makeRunKey("run-p1-one"),
      cost: centsToCost(7),
    });
    expect(reserved.ok).toBe(false);
    if (!reserved.ok) {
      expect(reserved.causeCode).toBe("DOMAIN_SPENDING_REFUSED");
      expect(reserved.message).toContain("spending cap plan");
      expect(reserved.message).not.toMatch(/\$\d|\d+\s*USD|\d+\s*US\s*dollar/i);
    }
    const runBack = catalogue.run(makeRunKey("run-p1-one"));
    expect(runBack.kind).toBe("found");
    if (runBack.kind === "found")
      expect(runBack.value.spending).toBeUndefined();
  });

  test("promise 2: exact cap fits; one ten-thousandth of a cent over is refused naming total, estimate and cap", async () => {
    const root = testFolder("spend-p2-");
    const catalogue = new Catalogue(join(root, "catalogue"));
    const clock = makeClock(Date.UTC(2026, 11, 15, 12, 0, 0));
    const cap = parseCapCost("0.10");
    expect(cap.ok).toBe(true);
    if (!cap.ok) return;
    const set = await changeSpendingCap({
      catalogue,
      clock,
      signal: new AbortController().signal,
      newCap: cap.value,
      oldCap: null,
    });
    expect(set.ok).toBe(true);

    await seedRunRecord(catalogue, "run-p2-fit");
    const fit = await reserveSpending({
      catalogue,
      clock,
      signal: new AbortController().signal,
      run: makeRunKey("run-p2-fit"),
      cost: 100_000,
    });
    expect(fit.ok).toBe(true);

    await seedRunRecord(catalogue, "run-p2-over");
    const over = await reserveSpending({
      catalogue,
      clock,
      signal: new AbortController().signal,
      run: makeRunKey("run-p2-over"),
      cost: 1,
    });
    expect(over.ok).toBe(false);
    if (!over.ok) {
      expect(over.causeCode).toBe("DOMAIN_SPENDING_REFUSED");
      expect(over.message).toContain(formatCostCents(100_000));
      expect(over.message).toContain(formatCostCents(1));
    }
  });

  test("promise 3 P: two real processes race for the last amount: one reserves, one is refused", async () => {
    const root = testFolder("spend-p3-");
    const catalogueRoot = join(root, "catalogue");
    const catalogue = new Catalogue(catalogueRoot);
    const clock = makeClock(Date.UTC(2026, 11, 15, 12, 0, 0));
    const cap = parseCapCost("0.07");
    if (!cap.ok) throw new Error("cap parse failed");
    await changeSpendingCap({
      catalogue,
      clock,
      signal: new AbortController().signal,
      newCap: cap.value,
      oldCap: null,
    });
    await seedRunRecord(catalogue, "run-race-1");
    await seedRunRecord(catalogue, "run-race-2");

    const workerScript = join(root, "race-worker.ts");
    const repoRoot = join(import.meta.dir, "..");
    writeFileSync(
      workerScript,
      [
        `import { RunKey } from ${JSON.stringify(join(repoRoot, "src/artifact/rules.ts"))};`,
        `import { Catalogue } from ${JSON.stringify(join(repoRoot, "src/catalogue/catalogue.ts"))};`,
        `import { reserveSpending } from ${JSON.stringify(join(repoRoot, "src/spending/store.ts"))};`,
        `import { existsSync } from "node:fs";`,
        `const [catRoot, runName, goFile] = process.argv.slice(2);`,
        `while (!existsSync(goFile)) await Bun.sleep(5);`,
        `const parsed = RunKey.parse(runName);`,
        `if (!parsed.ok) process.exit(2);`,
        `const res = await reserveSpending({`,
        `  catalogue: new Catalogue(catRoot),`,
        `  clock: { now: () => Date.UTC(2026, 11, 15, 12, 0, 0), wait: (ms) => Bun.sleep(ms), timeZone: "UTC" },`,
        `  signal: new AbortController().signal,`,
        `  run: parsed.value,`,
        `  cost: 70_000,`,
        `});`,
        `console.log(JSON.stringify(res));`,
      ].join("\n"),
    );

    const goFile = join(root, "go");
    const p1 = Bun.spawn(
      ["bun", workerScript, catalogueRoot, "run-race-1", goFile],
      { stdout: "pipe", stderr: "pipe" },
    );
    const p2 = Bun.spawn(
      ["bun", workerScript, catalogueRoot, "run-race-2", goFile],
      { stdout: "pipe", stderr: "pipe" },
    );
    writeFileSync(goFile, "go");
    const [out1, out2] = await Promise.all([
      new Response(p1.stdout).text(),
      new Response(p2.stdout).text(),
    ]);
    await Promise.all([p1.exited, p2.exited]);
    const r1: unknown = JSON.parse(out1.trim());
    const r2: unknown = JSON.parse(out2.trim());
    const okCount = [r1, r2].filter((r) => fieldIn(r, "ok") === true).length;
    const refusedCount = [r1, r2].filter(
      (r) =>
        fieldIn(r, "ok") === false &&
        fieldIn(r, "causeCode") === "DOMAIN_SPENDING_REFUSED",
    ).length;
    expect(okCount).toBe(1);
    expect(refusedCount).toBe(1);
  });

  test("promise 4: stop straight after reserving, and between the two writes, keeps the money in the total", async () => {
    const root = testFolder("spend-p4-");
    const catalogue = new CrashAfterRunWriteCatalogue(join(root, "catalogue"));
    const clock = makeClock(Date.UTC(2026, 11, 15, 12, 0, 0));
    const cap = parseCapCost("1.00");
    if (!cap.ok) throw new Error("cap parse failed");
    await changeSpendingCap({
      catalogue,
      clock,
      signal: new AbortController().signal,
      newCap: cap.value,
      oldCap: null,
    });
    await seedRunRecord(catalogue, "run-p4-stop");

    catalogue.crashOnce = true;
    let listHadRunBeforeRunWrite = false;
    catalogue.onBeforeRunWrite = () => {
      const raw = readFileSync(
        join(root, "catalogue", "spending", "spending.json"),
        "utf8",
      );
      if (raw.includes("run-p4-stop")) listHadRunBeforeRunWrite = true;
    };
    let crashed = "";
    try {
      await reserveSpending({
        catalogue,
        clock,
        signal: new AbortController().signal,
        run: makeRunKey("run-p4-stop"),
        cost: 70_000,
      });
    } catch (error) {
      crashed = error instanceof Error ? error.message : String(error);
    }
    expect(crashed).toBe("simulated crash between writes");
    expect(listHadRunBeforeRunWrite).toBe(false);

    const summary = await readSpendingMonth({
      catalogue,
      clock,
      month: "2026-12",
    });
    expect(summary.ok).toBe(true);
    if (summary.ok) {
      expect(summary.value.reserveCost).toBe(70_000);
      expect(summary.value.totalCost).toBe(70_000);
    }

    await seedRunRecord(catalogue, "run-p4-next");
    const next = await reserveSpending({
      catalogue,
      clock,
      signal: new AbortController().signal,
      run: makeRunKey("run-p4-next"),
      cost: 50_000,
    });
    expect(next.ok).toBe(true);

    const afterHeal = await readSpendingMonth({
      catalogue,
      clock,
      month: "2026-12",
    });
    expect(afterHeal.ok).toBe(true);
    if (afterHeal.ok) {
      expect(afterHeal.value.reserveCost).toBe(120_000);
    }
  });

  test("promise 5: reservation before midnight at month end in non-UTC zone stays in that day and month when settled later", async () => {
    const root = testFolder("spend-p5-");
    const catalogue = new Catalogue(join(root, "catalogue"));
    const clock = makeClock(
      Date.UTC(2026, 11, 1, 2, 30, 0),
      "America/New_York",
    );
    const cap = parseCapCost("1.00");
    if (!cap.ok) throw new Error("cap parse failed");
    await changeSpendingCap({
      catalogue,
      clock,
      signal: new AbortController().signal,
      newCap: cap.value,
      oldCap: null,
    });
    await seedRunRecord(catalogue, "run-p5-ny");
    const res = await reserveSpending({
      catalogue,
      clock,
      signal: new AbortController().signal,
      run: makeRunKey("run-p5-ny"),
      cost: 70_000,
    });
    expect(res.ok).toBe(true);

    clock.set(Date.UTC(2026, 11, 1, 15, 0, 0));
    const settled = await settleSpending({
      catalogue,
      clock,
      signal: new AbortController().signal,
      run: makeRunKey("run-p5-ny"),
      cost: 70_000,
      answer: { kind: "done", realCost: 64_000 },
    });
    expect(settled.ok).toBe(true);

    const nov = await readSpendingMonth({
      catalogue,
      clock,
      month: "2026-11",
    });
    expect(nov.ok).toBe(true);
    if (nov.ok) expect(nov.value.settleCost).toBe(64_000);

    const dec = await readSpendingMonth({
      catalogue,
      clock,
      month: "2026-12",
    });
    expect(dec.ok).toBe(true);
    if (dec.ok) {
      expect(dec.value.settleCost).toBe(0);
      expect(dec.value.dayCount).toBe(0);
    }
  });

  test("promise 7: missing listed record, damaged record, and damaged spending.json each refuse and name the file", async () => {
    const root = testFolder("spend-p7-");
    const catalogue = new Catalogue(join(root, "catalogue"));
    const clock = makeClock(Date.UTC(2026, 11, 15, 12, 0, 0));
    const cap = parseCapCost("1.00");
    if (!cap.ok) throw new Error("cap parse failed");
    await changeSpendingCap({
      catalogue,
      clock,
      signal: new AbortController().signal,
      newCap: cap.value,
      oldCap: null,
    });
    await seedRunRecord(catalogue, "run-p7-one");
    await reserveSpending({
      catalogue,
      clock,
      signal: new AbortController().signal,
      run: makeRunKey("run-p7-one"),
      cost: 50_000,
    });
    await seedRunRecord(catalogue, "run-p7-two");

    rmSync(join(root, "catalogue", "runs", "run-p7-one.json"));
    const missingRefusal = await reserveSpending({
      catalogue,
      clock,
      signal: new AbortController().signal,
      run: makeRunKey("run-p7-two"),
      cost: 50_000,
    });
    expect(missingRefusal.ok).toBe(false);
    if (!missingRefusal.ok) {
      expect(missingRefusal.causeCode).toBe("DOMAIN_SPENDING_UNREADABLE");
      expect(missingRefusal.message).toContain("run-p7-one.json");
    }

    writeFileSync(
      join(root, "catalogue", "runs", "run-p7-one.json"),
      "{not-json",
    );
    const damagedRun = await reserveSpending({
      catalogue,
      clock,
      signal: new AbortController().signal,
      run: makeRunKey("run-p7-two"),
      cost: 50_000,
    });
    expect(damagedRun.ok).toBe(false);
    if (!damagedRun.ok) {
      expect(damagedRun.causeCode).toBe("DOMAIN_SPENDING_UNREADABLE");
      expect(damagedRun.message).toContain("run-p7-one.json");
    }

    writeFileSync(join(root, "catalogue", "spending", "spending.json"), "{bad");
    const damagedSpending = await reserveSpending({
      catalogue,
      clock,
      signal: new AbortController().signal,
      run: makeRunKey("run-p7-two"),
      cost: 50_000,
    });
    expect(damagedSpending.ok).toBe(false);
    if (!damagedSpending.ok) {
      expect(damagedSpending.causeCode).toBe("DOMAIN_SPENDING_UNREADABLE");
      expect(damagedSpending.message).toContain("spending.json");
    }
  });

  test("promise 14: settling or reserving twice changes nothing", async () => {
    const root = testFolder("spend-p14-");
    const catalogue = new Catalogue(join(root, "catalogue"));
    const clock = makeClock(Date.UTC(2026, 11, 15, 12, 0, 0));
    const cap = parseCapCost("1.00");
    if (!cap.ok) throw new Error("cap parse failed");
    await changeSpendingCap({
      catalogue,
      clock,
      signal: new AbortController().signal,
      newCap: cap.value,
      oldCap: null,
    });
    await seedRunRecord(catalogue, "run-p14-one");

    const r1 = await reserveSpending({
      catalogue,
      clock,
      signal: new AbortController().signal,
      run: makeRunKey("run-p14-one"),
      cost: 70_000,
    });
    const r2 = await reserveSpending({
      catalogue,
      clock,
      signal: new AbortController().signal,
      run: makeRunKey("run-p14-one"),
      cost: 70_000,
    });
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    const mid = await readSpendingMonth({ catalogue, clock, month: "2026-12" });
    expect(mid.ok).toBe(true);
    if (mid.ok) expect(mid.value.reserveCost).toBe(70_000);

    await settleSpending({
      catalogue,
      clock,
      signal: new AbortController().signal,
      run: makeRunKey("run-p14-one"),
      cost: 70_000,
      answer: { kind: "done", realCost: 64_000 },
    });
    await settleSpending({
      catalogue,
      clock,
      signal: new AbortController().signal,
      run: makeRunKey("run-p14-one"),
      cost: 70_000,
      answer: { kind: "done", realCost: 64_000 },
    });
    const end = await readSpendingMonth({ catalogue, clock, month: "2026-12" });
    expect(end.ok).toBe(true);
    if (end.ok) {
      expect(end.value.settleCost).toBe(64_000);
      expect(end.value.reserveCost).toBe(0);
    }
  });
});
