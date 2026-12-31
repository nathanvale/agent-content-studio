import { expect, test } from "bun:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RunKey } from "../src/artifact/rules.ts";
import { Catalogue } from "../src/catalogue/catalogue.ts";
import { reserveDrawSpending } from "../src/commands/draw-spending.ts";
import type { SpendingStudio } from "../src/commands/spending-look.ts";
import type { ImageLook } from "../src/shared/ports.ts";
import { centsToCost } from "../src/spending/cost.ts";
import { fieldIn, planMeme, setTestSpendingCap } from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";

const freeFailure = {
  kind: "failed",
  causeCode: "server-error",
  message: "made up",
  sent: true,
  paid: "no",
  usage: null,
} as const;

const paidInFull: ImageLook = { ...freeFailure, paid: "unknown" };

function studioThatSays(name: string, look: ImageLook) {
  const asked: string[] = [];
  const studio: SpendingStudio = {
    name,
    look: (run) => {
      asked.push(run.text);
      return Promise.resolve(look);
    },
  };
  return { asked, studio };
}

function runNamed(text: string): RunKey {
  const parsed = RunKey.parse(text);
  if (!parsed.ok) throw new Error(`${text} is not a Run key`);
  return parsed.value;
}

async function openRunAt(studioName: string, cents: number) {
  const base = skeleton();
  await setTestSpendingCap(base.stateRoot, "0.15");
  const catalogue = new Catalogue(join(base.stateRoot, "catalogue"));
  const clock = {
    now: () => 0,
    wait: () => Promise.resolve(),
    timeZone: "UTC",
  };
  const signal = new AbortController().signal;
  const transaction = {
    record: async <T>(_: string, operation: () => Promise<T>) => operation(),
    notNeeded: () => Promise.resolve(),
  };
  const notSent: ImageLook = { kind: "not-sent" };
  const reserve = async (
    run: string,
    studio: string,
    cost: number,
    studios: readonly SpendingStudio[],
  ) => {
    const key = runNamed(run);
    await catalogue.createRun({
      kind: "active",
      run: key,
      requestSha256: "a".repeat(64),
      askedBy: "made-up",
      imageStudio: { kind: "studio", studio },
    });
    return reserveDrawSpending({
      transaction,
      catalogue,
      clock,
      signal,
      draw: {
        run: key,
        cost: centsToCost(cost),
        look: () => Promise.resolve(notSent),
        studios,
      },
    });
  };
  const first = await reserve("run-open-1", studioName, cents, []);
  expect(first.ok).toBe(true);
  return {
    next: (studio: string, cost: number, studios: readonly SpendingStudio[]) =>
      reserve("run-next-1", studio, cost, studios),
    firstEnding: () => {
      const back = catalogue.run(runNamed("run-open-1"));
      return back.kind === "found" ? back.value.spending?.ending : back.kind;
    },
    clear: () => {
      rmSync(base.home, { recursive: true });
    },
  };
}

test.each([
  ["a meme first, an infographic next", "pictures", 7, "infographics", 10],
  ["an infographic first, a meme next", "infographics", 10, "pictures", 7],
])(
  "17 cents against a 15 cent cap is refused: %s",
  async (_, firstStudio, firstCents, nextStudio, nextCents) => {
    const state = await openRunAt(firstStudio, firstCents);
    try {
      const wrongOne = studioThatSays(nextStudio, freeFailure);
      const rightOne = studioThatSays(firstStudio, { kind: "not-sent" });
      const refused = await state.next(nextStudio, nextCents, [
        wrongOne.studio,
        rightOne.studio,
      ]);
      expect(refused).toMatchObject({
        ok: false,
        causeCode: "DOMAIN_SPENDING_REFUSED",
      });
      expect(state.firstEnding()).toBeNull();
      expect(wrongOne.asked).toEqual([]);
      expect(rightOne.asked).toEqual(["run-open-1"]);
    } finally {
      state.clear();
    }
  },
);

test("the Studio a Run names may free its cost, so the next picture fits the cap", async () => {
  const state = await openRunAt("infographics", 10);
  try {
    const allowed = await state.next("pictures", 7, [
      studioThatSays("pictures", paidInFull).studio,
      studioThatSays("infographics", freeFailure).studio,
    ]);
    expect(allowed.ok).toBe(true);
    expect(state.firstEnding()).toBe("failed");
  } finally {
    state.clear();
  }
});

test.each<[string, readonly SpendingStudio[]]>([
  ["is not connected", [studioThatSays("pictures", freeFailure).studio]],
  [
    "cannot answer",
    [
      {
        name: "infographics",
        look: () => Promise.reject(new Error("made-up folder is unreadable")),
      },
    ],
  ],
  [
    "answers with a cost that is not a number",
    [
      studioThatSays("infographics", {
        ...freeFailure,
        usage: { usCents: Number.NaN, costFrom: "usage" },
      }).studio,
    ],
  ],
  [
    "shares its name with another",
    [
      studioThatSays("infographics", freeFailure).studio,
      studioThatSays("infographics", freeFailure).studio,
    ],
  ],
])("a Run keeps its cost held when its Studio %s", async (_, studios) => {
  const state = await openRunAt("infographics", 10);
  try {
    expect(await state.next("pictures", 7, studios)).toMatchObject({
      ok: false,
      causeCode: "DOMAIN_SPENDING_REFUSED",
    });
    expect(state.firstEnding()).toBeNull();
  } finally {
    state.clear();
  }
});

test("meme make never asks the connected image Studio about an older Run another Studio drew", async () => {
  const studio = skeleton();
  const { imageStudio } = studio.fakes;
  try {
    await setTestSpendingCap(studio.stateRoot, "0.13");
    const left = await planMeme(studio);
    const realDraw = imageStudio.draw.bind(imageStudio);
    imageStudio.draw = () => Promise.reject(new Error("made-up crash"));
    await studio.run(left.yes);
    imageStudio.draw = realDraw;
    const path = join(
      studio.stateRoot,
      "catalogue",
      "runs",
      `${left.run}.json`,
    );
    const saved = readFileSync(path, "utf8");
    const other = saved.replace("fake-image-studio", "older-image-studio");
    expect(other).not.toBe(saved);
    writeFileSync(path, other);
    const realLook = imageStudio.look.bind(imageStudio);
    imageStudio.look = (run) =>
      run.text === left.run ? Promise.resolve(freeFailure) : realLook(run);

    const next = await planMeme(studio);
    expect(
      fieldIn(fieldIn(next.plan.data, "spending"), "wouldRefuse"),
    ).toContain("cap");
    const made = await studio.run(next.yes);
    expect(made.causeCode, made.message).toBe("DOMAIN_SPENDING_REFUSED");
    expect(imageStudio.sent).toEqual([]);
    expect(readFileSync(path, "utf8")).toBe(other);

    writeFileSync(path, saved);
    const freed = await studio.run(next.yes);
    expect(freed.causeCode, freed.message).toBe("SUCCESS_COMPLETED");
  } finally {
    rmSync(studio.home, { recursive: true });
  }
});
