import { describe, expect, test } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RunKey } from "../src/artifact/rules.ts";
import { Catalogue } from "../src/catalogue/catalogue.ts";
import { resetSpending } from "../src/spending/change.ts";
import { atCapLimit } from "../src/spending/cost.ts";
import {
  readSpendingMonth,
  reserveSpending,
  settleSpending,
} from "../src/spending/store.ts";
import { fieldIn, setTestSpendingCap } from "./support/meme.ts";
import { testFolder } from "./support/test-folder.ts";

const lateEvening = Date.UTC(2026, 11, 15, 23, 59, 0);
const signal = new AbortController().signal;

function refusalText(
  answer:
    | { readonly ok: true }
    | { readonly ok: false; readonly message: string },
): string {
  return answer.ok ? "" : answer.message;
}

async function moneyStore() {
  const catalogue = new Catalogue(
    join(testFolder("spend-limits-"), "catalogue"),
  );
  await setTestSpendingCap(catalogue);
  let now = lateEvening;
  const clock = {
    now: () => now,
    wait: () => Promise.resolve(),
    timeZone: "UTC",
  };
  const keyOf = (name: string) => {
    const key = RunKey.parse(name);
    if (!key.ok) throw new Error(key.cause);
    return key.value;
  };
  const reserve = async (name: string) => {
    const run = keyOf(name);
    if (catalogue.run(run).kind === "missing")
      await catalogue.createRun({
        kind: "active",
        run,
        requestSha256: "a".repeat(64),
        askedBy: "me",
        imageStudio: { kind: "studio", studio: "fake-image-studio" },
      });
    return reserveSpending({ catalogue, clock, signal, run, cost: 10_000 });
  };
  const settle = (name: string, kind: "failed" | "not-sent") =>
    settleSpending({
      catalogue,
      clock,
      signal,
      run: keyOf(name),
      cost: 10_000,
      answer:
        kind === "not-sent"
          ? { kind, causeCode: "not-sent" }
          : {
              kind,
              sent: true,
              paid: "no",
              usageCost: null,
              causeCode: "server-error",
            },
    });
  return {
    catalogue,
    clock,
    reserve,
    settle,
    moveClock: (milliseconds: number) => {
      now += milliseconds;
    },
    moneyFile: join(catalogue.root, "spending", "spending.json"),
  };
}

describe("20 pictures in one local day", () => {
  test("20 are allowed, the next is refused, one given back makes room, and a new day starts again", async () => {
    const store = await moneyStore();
    for (let count = 1; count <= 20; count += 1)
      expect(await store.reserve(`run-day-${String(count)}`)).toMatchObject({
        ok: true,
      });
    const refused = await store.reserve("run-day-21");
    expect(refused).toMatchObject({ causeCode: "DOMAIN_SPENDING_REFUSED" });
    expect(refusalText(refused)).toContain("daily limit of 20");
    expect(await store.reserve("run-day-20")).toMatchObject({ ok: true });
    await store.settle("run-day-20", "not-sent");
    expect(await store.reserve("run-day-21")).toMatchObject({ ok: true });
    expect(await store.reserve("run-day-22")).toMatchObject({ ok: false });
    store.moveClock(120_000);
    expect(await store.reserve("run-day-22")).toMatchObject({ ok: true });
  });
});

describe("a Run that is already open still needs a cap and no stop", () => {
  test("it is refused when the money file is gone, and the message names the file", async () => {
    const store = await moneyStore();
    await store.reserve("run-open");
    rmSync(store.moneyFile);
    const refused = await store.reserve("run-open");
    expect(refused).toMatchObject({ causeCode: "DOMAIN_SPENDING_UNREADABLE" });
    expect(refusalText(refused)).toContain("spending.json is missing");
  });

  test("it is refused while pictures are stopped", async () => {
    const store = await moneyStore();
    await store.reserve("run-open");
    for (const name of ["run-a", "run-b", "run-c"]) {
      await store.reserve(name);
      await store.settle(name, "failed");
    }
    expect(refusalText(await store.reserve("run-open"))).toContain(
      "spending reset plan",
    );
  });
});

test("a reset is kept with the Runs that were shown and the order it counts from", async () => {
  const store = await moneyStore();
  const names = ["run-a", "run-b", "run-c"];
  for (const name of names) {
    await store.reserve(name);
    await store.settle(name, "failed");
  }
  const { catalogue, clock } = store;
  await resetSpending({ catalogue, clock, signal, runs: names });
  const saved: unknown = JSON.parse(readFileSync(store.moneyFile, "utf8"));
  expect(fieldIn(saved, "resets")).toEqual([
    { at: lateEvening, fromOrder: 4, runs: names },
  ]);
});

test("two Run records with the same order number are refused and both are named", async () => {
  const store = await moneyStore();
  await store.reserve("run-one");
  await store.reserve("run-two");
  const path = join(store.catalogue.root, "runs", "run-two.json");
  writeFileSync(
    path,
    readFileSync(path, "utf8").replace('"order": 2', '"order": 1'),
  );
  const read = await readSpendingMonth(store);
  expect(read).toMatchObject({
    ok: false,
    causeCode: "DOMAIN_SPENDING_UNREADABLE",
  });
  if (read.ok) return;
  expect(read.message).toContain("run-one.json");
  expect(read.message).toContain("run-two.json");
});

test.each([
  { total: 799_999, cap: 1_000_000, warns: false },
  { total: 800_000, cap: 1_000_000, warns: true },
  { total: 0, cap: 0, warns: false },
  { total: 5, cap: null, warns: false },
])(
  "the warning starts at 80% of the cap: $total of $cap",
  ({ total, cap, warns }) => {
    expect(atCapLimit(total, cap)).toBe(warns);
  },
);
