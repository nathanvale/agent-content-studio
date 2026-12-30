import { describe, expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { RunKey } from "../src/artifact/rules.ts";
import { Catalogue } from "../src/catalogue/catalogue.ts";
import {
  completeHandInRun,
  fieldIn,
  handInFlags,
  makeHandInStudio,
  planMeme,
  textIn,
} from "./support/meme.ts";
import { FakeImageStudio } from "./support/fakes/image-studio.ts";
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

async function seedOpenRun(
  stateRoot: string,
  run: string,
  requestSha256: string,
  order: number,
) {
  const cat = new Catalogue(join(stateRoot, "catalogue"));
  const key = RunKey.parse(run);
  if (!key.ok) throw new Error(`bad key ${run}`);
  await cat.createRun({
    kind: "active",
    run: key.value,
    requestSha256,
    askedBy: "me",
    imageStudio: { kind: "studio", studio: "fake-image-studio" },
    spending: {
      order,
      day: "2026-12-15",
      month: "2026-12",
      reserveCost: 70_000,
      settleCost: null,
      ending: null,
      causeCode: null,
    },
  });
  return { cat, key: key.value };
}

describe("spending CLI commands and meme make integration", () => {
  test("promise 1: no cap refuses meme make before anything is sent or reserved", async () => {
    const studio = skeleton({ initialNow: Date.UTC(2026, 11, 15, 12, 0, 0) });
    const { yes } = await planMeme(studio);
    const made = await studio.run(yes);
    expect(made.causeCode, made.message).toBe("DOMAIN_SPENDING_REFUSED");
    expect(made.message).toContain("spending cap plan");
    expect(made.message).not.toMatch(/\$\d|\d+\s*USD|\d+\s*US\s*dollar/i);
    expect(studio.fakes.imageStudio.sent.length).toBe(0);
  });

  test("promise 2 & 80% notice: exact cap allowed, over cap refused, 80% warning shown in plan and make", async () => {
    const studio = skeleton({ initialNow: Date.UTC(2026, 11, 15, 12, 0, 0) });
    await setCapThroughCli(studio, "0.08");
    const p1 = await planMeme(studio);
    expect(p1.plan.message).toContain("Spending notice:");
    const m1 = await studio.run(p1.yes);
    expect(m1.causeCode, m1.message).toBe("SUCCESS_COMPLETED");
    expect(m1.message).toContain("Spending notice:");

    const p2 = await planMeme(studio);
    expect(p2.plan.message).toContain("Spending:");
    const m2 = await studio.run(p2.yes);
    expect(m2.causeCode, m2.message).toBe("DOMAIN_SPENDING_REFUSED");
    expect(m2.message).toContain("6.4 US cents");
    expect(m2.message).toContain("7 US cents");
    expect(m2.message).toContain("8 US cents");
    expect(studio.fakes.imageStudio.sent.length).toBe(1);
  });

  test("promise 6: every row of Table D through meme make with fake Studio", async () => {
    const baseMs = Date.UTC(2026, 11, 15, 12, 0, 0);
    const makeRow = async (
      answer: FakeImageStudio["answer"],
      expected: {
        readonly spent: number;
        readonly held: number;
        readonly dayCount: number;
        readonly countsToStop: boolean;
      },
    ) => {
      const fake = new FakeImageStudio(answer);
      const studio = skeleton({ imageStudio: fake, initialNow: baseMs });
      await setCapThroughCli(studio, "5.00");
      const { yes } = await planMeme(studio);
      await studio.run(yes);
      const shown = await studio.run(["spending", "show"]);
      expect(shown.causeCode, shown.message).toBe("SUCCESS_UNCHANGED");
      expect(fieldIn(shown.data, "spentUsCents")).toBe(expected.spent);
      expect(fieldIn(shown.data, "heldUsCents")).toBe(expected.held);
      expect(fieldIn(shown.data, "dayCount")).toBe(expected.dayCount);
      for (let i = 0; i < 2; i += 1) {
        fake.answer = {
          kind: "failed",
          causeCode: "server-error",
          message: "boom",
          sent: true,
          paid: "unknown",
          usage: null,
        };
        const p = await planMeme(studio);
        await studio.run(p.yes);
      }
      const after = await studio.run(["spending", "show"]);
      expect(fieldIn(after.data, "stopped")).toBe(expected.countsToStop);
    };

    const rows: readonly [
      FakeImageStudio["answer"],
      {
        readonly spent: number;
        readonly held: number;
        readonly dayCount: number;
        readonly countsToStop: boolean;
      },
    ][] = [
      [
        { kind: "not-sent" },
        { spent: 0, held: 0, dayCount: 0, countsToStop: false },
      ],
      [
        { kind: "refused", cause: "no", repair: "try later" },
        { spent: 0, held: 0, dayCount: 0, countsToStop: false },
      ],
      [
        {
          kind: "failed",
          causeCode: "bad-input",
          message: "not sent",
          sent: false,
          paid: "no",
          usage: null,
        },
        { spent: 0, held: 0, dayCount: 0, countsToStop: false },
      ],
      [undefined, { spent: 6.4, held: 0, dayCount: 1, countsToStop: false }],
      [
        { kind: "blocked", stage: "input", categories: ["policy"] },
        { spent: 7, held: 0, dayCount: 1, countsToStop: false },
      ],
      [
        {
          kind: "failed",
          causeCode: "partial",
          message: "usage known",
          sent: true,
          paid: "yes",
          usage: { usCents: 3.2, costFrom: "usage" },
        },
        { spent: 3.2, held: 0, dayCount: 1, countsToStop: true },
      ],
      [
        {
          kind: "failed",
          causeCode: "unpaid",
          message: "not charged",
          sent: true,
          paid: "no",
          usage: null,
        },
        { spent: 0, held: 0, dayCount: 1, countsToStop: true },
      ],
      [
        {
          kind: "failed",
          causeCode: "unknown-pay",
          message: "unknown",
          sent: "unknown",
          paid: "unknown",
          usage: null,
        },
        { spent: 7, held: 0, dayCount: 1, countsToStop: true },
      ],
      [
        {
          kind: "in-doubt",
          causeCode: "timeout",
          message: "lost reply",
          sent: true,
          paid: "unknown",
        },
        { spent: 7, held: 0, dayCount: 1, countsToStop: true },
      ],
      [
        { kind: "drawing" },
        { spent: 0, held: 7, dayCount: 1, countsToStop: false },
      ],
    ];
    for (const [answer, expected] of rows) await makeRow(answer, expected);
  });

  test("promise 8: already-drawn unsaved picture is still returned and saved at cap, over day limit, and while stopped, with no second request", async () => {
    const fake = new FakeImageStudio();
    const studio = skeleton({
      imageStudio: fake,
      initialNow: Date.UTC(2026, 11, 15, 12, 0, 0),
    });
    await setCapThroughCli(studio, "1.00");

    const { run, yes } = await planMeme(studio);
    const drawn = await studio.run(yes);
    expect(drawn.causeCode, drawn.message).toBe("SUCCESS_COMPLETED");
    expect(fake.sent.length).toBe(1);

    rmSync(join(studio.stateRoot, "catalogue", "artifacts", `art-${run}.json`));
    rmSync(
      join(
        studio.stateRoot,
        "catalogue",
        "artifacts",
        `art-${run}.preview.png`,
      ),
    );

    await setCapThroughCli(studio, "0.01");
    fake.answer = {
      kind: "failed",
      causeCode: "err",
      message: "fail",
      sent: true,
      paid: "no",
      usage: null,
    };
    const cat = new Catalogue(join(studio.stateRoot, "catalogue"));
    for (let i = 1; i <= 20; i += 1) {
      const parsed = RunKey.parse(`run-fill-${String(i)}`);
      if (!parsed.ok) throw new Error("bad key");
      await cat.createRun({
        kind: "active",
        run: parsed.value,
        requestSha256: "b".repeat(64),
        askedBy: "me",
        imageStudio: { kind: "studio", studio: "fake-image-studio" },
        spending: {
          order: 10 + i,
          day: "2026-12-15",
          month: "2026-12",
          reserveCost: 0,
          settleCost: 0,
          ending: "failed",
          causeCode: "err",
        },
      });
    }

    const shown = await studio.run(["spending", "show"]);
    expect(fieldIn(shown.data, "stopped")).toBe(true);
    expect(fieldIn(shown.data, "dayCount")).toBe(21);

    const recovered = await studio.run(yes);
    expect(recovered.causeCode, recovered.message).toBe("SUCCESS_COMPLETED");
    expect(fake.sent.length).toBe(1);
  });

  test("promise 9: three failures stop pictures; blocked between does not count; reset needs yes; one trial; failed trial stops again; good one clears", async () => {
    const fake = new FakeImageStudio();
    const studio = skeleton({
      imageStudio: fake,
      initialNow: Date.UTC(2026, 11, 15, 12, 0, 0),
    });
    await setCapThroughCli(studio, "5.00");

    const noStopPlan = await studio.run(["spending", "reset", "plan"]);
    expect(noStopPlan.causeCode).toBe("DOMAIN_SPENDING_REFUSED");

    const failAnswer = {
      kind: "failed",
      causeCode: "provider-500",
      message: "server error",
      sent: true,
      paid: "no",
      usage: null,
    } as const;

    fake.answer = failAnswer;
    await studio.run((await planMeme(studio)).yes);
    await studio.run((await planMeme(studio)).yes);

    fake.answer = { kind: "blocked", stage: "output", categories: ["safety"] };
    await studio.run((await planMeme(studio)).yes);
    expect(
      fieldIn((await studio.run(["spending", "show"])).data, "stopped"),
    ).toBe(false);

    fake.answer = failAnswer;
    await studio.run((await planMeme(studio)).yes);
    expect(
      fieldIn((await studio.run(["spending", "show"])).data, "stopped"),
    ).toBe(true);

    const blocked = await studio.run((await planMeme(studio)).yes);
    expect(blocked.causeCode).toBe("DOMAIN_SPENDING_REFUSED");
    expect(blocked.message).toContain("spending reset plan");

    const resetPlan = await studio.run(["spending", "reset", "plan"]);
    expect(resetPlan.causeCode, resetPlan.message).toBe("SUCCESS_UNCHANGED");
    const wrongReset = await studio.run([
      "spending",
      "reset",
      "--yes",
      "0".repeat(64),
    ]);
    expect(wrongReset.causeCode).toBe("DOMAIN_YES_MISMATCH");

    const resetYes = fieldIn(resetPlan.data, "yesCommand");
    if (!Array.isArray(resetYes)) throw new Error("missing reset yesCommand");
    const resetDone = await studio.run(resetYes.map(String));
    expect(resetDone.causeCode, resetDone.message).toBe("SUCCESS_COMPLETED");

    fake.answer = failAnswer;
    await studio.run((await planMeme(studio)).yes);
    expect(
      fieldIn((await studio.run(["spending", "show"])).data, "stopped"),
    ).toBe(true);

    const resetPlan2 = await studio.run(["spending", "reset", "plan"]);
    expect(resetPlan2.causeCode).toBe("SUCCESS_UNCHANGED");
    const resetRuns2 = fieldIn(resetPlan2.data, "runs");
    expect(Array.isArray(resetRuns2) && resetRuns2.length).toBe(1);
    const resetYes2 = fieldIn(resetPlan2.data, "yesCommand");
    if (!Array.isArray(resetYes2))
      throw new Error("missing reset yesCommand 2");
    expect((await studio.run(resetYes2.map(String))).causeCode).toBe(
      "SUCCESS_COMPLETED",
    );

    const openTrialPlan = await planMeme(studio);
    await seedOpenRun(
      studio.stateRoot,
      openTrialPlan.run,
      openTrialPlan.fingerprint,
      99,
    );
    const secondTrialPlan = await planMeme(studio);
    const secondTrialRes = await studio.run(secondTrialPlan.yes);
    expect(secondTrialRes.causeCode).toBe("DOMAIN_SPENDING_REFUSED");
    expect(secondTrialRes.message).toContain("one picture");

    fake.answer = undefined;
    const trial1Res = await studio.run(openTrialPlan.yes);
    expect(trial1Res.causeCode, trial1Res.message).toBe("SUCCESS_COMPLETED");
    expect(
      fieldIn((await studio.run(["spending", "show"])).data, "stopped"),
    ).toBe(false);
  });

  test("promise 10 & 11: while one picture is drawn, a second Run is refused with nothing reserved; another not-sent Run keeps its reservation", async () => {
    const fake = new FakeImageStudio();
    const studio = skeleton({
      imageStudio: fake,
      initialNow: Date.UTC(2026, 11, 15, 12, 0, 0),
    });
    await setCapThroughCli(studio, "5.00");

    const { cat, key: unsentKey } = await seedOpenRun(
      studio.stateRoot,
      "run-unsent-other",
      "c".repeat(64),
      1,
    );

    const gate = fake.holdNextDraw();
    const p1 = await planMeme(studio);
    const firstPromise = studio.run(p1.yes);
    await gate.reached;

    const p2 = await planMeme(studio);
    const second = await studio.run(p2.yes);
    expect(second.causeCode).toBe("DOMAIN_CHANGE_HELD");
    const p2Key = RunKey.parse(p2.run);
    expect(p2Key.ok).toBe(true);
    if (p2Key.ok) expect(cat.run(p2Key.value).kind).toBe("missing");

    gate.release();
    const first = await firstPromise;
    expect(first.causeCode, first.message).toBe("SUCCESS_COMPLETED");

    const unsentBack = cat.run(unsentKey);
    if (unsentBack.kind !== "found" || unsentBack.value.kind !== "active")
      throw new Error("The unsent Run is not active.");
    expect(unsentBack.value.spending?.ending).toBeNull();
    expect(unsentBack.value.spending?.reserveCost).toBe(70_000);
  });

  test("promise 12: two labels add up apart and share one cap", async () => {
    const studio = skeleton({ initialNow: Date.UTC(2026, 11, 15, 12, 0, 0) });
    await setCapThroughCli(studio, "0.14");

    const p1 = await planMeme(studio);
    expect((await studio.run([...p1.yes, "--asked-by", "sam"])).causeCode).toBe(
      "SUCCESS_COMPLETED",
    );
    const p2 = await planMeme(studio);
    expect(
      (await studio.run([...p2.yes, "--asked-by", "alex"])).causeCode,
    ).toBe("SUCCESS_COMPLETED");

    const shown = await studio.run(["spending", "show"]);
    expect(shown.causeCode).toBe("SUCCESS_UNCHANGED");
    expect(fieldIn(shown.data, "spentUsCents")).toBe(12.8);
    expect(fieldIn(shown.data, "byLabel")).toEqual([
      { askedBy: "alex", spentUsCents: 6.4, heldUsCents: 0, totalUsCents: 6.4 },
      { askedBy: "sam", spentUsCents: 6.4, heldUsCents: 0, totalUsCents: 6.4 },
    ]);

    const p3 = await planMeme(studio);
    const third = await studio.run([...p3.yes, "--asked-by", "sam"]);
    expect(third.causeCode).toBe("DOMAIN_SPENDING_REFUSED");
  });

  test("promise 13: hand-in picture needs no cap and writes no money field", async () => {
    const studio = makeHandInStudio();
    const { plan, run, yes } = await planMeme(studio, undefined, handInFlags);
    expect(fieldIn(plan.data, "spending")).toBeUndefined();
    const handInPath = textIn(plan.data, "path");
    const done = await completeHandInRun(studio, yes, handInPath, 1);
    expect(done.causeCode).toBe("SUCCESS_COMPLETED");
    const raw: unknown = JSON.parse(
      readFileSync(
        join(studio.stateRoot, "catalogue", "runs", `${run}.json`),
        "utf8",
      ),
    );
    expect(fieldIn(raw, "spending")).toBeUndefined();
  });
});
