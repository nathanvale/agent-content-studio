import { costLabelOf } from "../spending/rules.ts";
import type { RunKey } from "../artifact/rules.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import type { ImageResult, InfographicAnswer } from "../shared/ports.ts";
import { atCapLimit } from "../spending/cost.ts";
import type {
  RunSpending,
  SpendingClock,
  SpendingMonthTotal,
  SpendingSettleAnswer,
} from "../spending/rules.ts";
import {
  readSpendingMonth,
  reserveSpending,
  settleSpending,
} from "../spending/store.ts";
import {
  lookBeforeDraw,
  lookIsSent,
  spendingAnswerOf,
} from "./spending-look.ts";
import type {
  LookAtRun,
  OtherEnding,
  SpendingRefusal,
  SpendingStudio,
} from "./spending-look.ts";
import { spendingMonthData } from "./spending-month.ts";
import type { Wiring } from "./wiring.ts";

type SpendingChange = {
  record<T>(
    effect: "spending.reserve" | "spending.settle",
    operation: () => Promise<T>,
    readBack: (result: T) => Promise<boolean>,
  ): Promise<T>;
  notNeeded(input: {
    readonly effect: "spending.reserve" | "spending.settle";
    readonly reason: string;
  }): Promise<void>;
};

export type SpendingDraw = {
  readonly run: RunKey;
  readonly cost: number | null;
  readonly look: LookAtRun;
  readonly studios: readonly SpendingStudio[];
};

function costIsHeld(catalogue: Catalogue, run: RunKey): boolean {
  const back = catalogue.run(run);
  return (
    back.kind === "found" &&
    back.value.kind !== "left" &&
    back.value.spending !== undefined &&
    back.value.spending.ending === null
  );
}

export async function preflightDrawSpending(input: {
  readonly wiring: Wiring;
  readonly catalogue: Catalogue;
  readonly draw: SpendingDraw;
}): Promise<{ readonly ok: true } | SpendingRefusal> {
  const { run, cost, look, studios } = input.draw;
  if (cost === null) return { ok: true };
  const looked = await lookBeforeDraw({
    catalogue: input.catalogue,
    clock: input.wiring.clock,
    look,
    studios,
    run,
    cost,
  });
  return looked.ok ? { ok: true } : looked;
}

function spendingOf(
  catalogue: Catalogue,
  run: RunKey,
): RunSpending | undefined {
  const back = catalogue.run(run);
  return back.kind === "found" && back.value.kind !== "left"
    ? back.value.spending
    : undefined;
}

async function settleThenReserve(input: {
  readonly catalogue: Catalogue;
  readonly clock: SpendingClock;
  readonly signal: AbortSignal;
  readonly run: RunKey;
  readonly cost: number;
  readonly endings: readonly OtherEnding[];
}): Promise<Awaited<ReturnType<typeof reserveSpending>>> {
  for (const { run, answer } of input.endings) {
    const settled = await settleSpending({ ...input, run, answer });
    if (!settled.ok) return settled;
  }
  return reserveSpending(input);
}

export async function reserveDrawSpending(input: {
  readonly transaction: SpendingChange;
  readonly catalogue: Catalogue;
  readonly clock: SpendingClock;
  readonly draw: SpendingDraw;
  readonly signal: AbortSignal;
}): Promise<
  { readonly ok: true; readonly isFresh: boolean } | SpendingRefusal
> {
  const { catalogue, clock, signal } = input;
  const { run, cost, look, studios } = input.draw;
  if (cost === null) {
    await input.transaction.notNeeded({
      effect: "spending.reserve",
      reason: "This picture costs no money.",
    });
    return { ok: true, isFresh: false };
  }
  const looked = await lookBeforeDraw({
    catalogue,
    clock,
    look,
    studios,
    run,
    cost,
  });
  if (!looked.ok) return looked;
  if (looked.kind === "sent") {
    await input.transaction.notNeeded({
      effect: "spending.reserve",
      reason: "The image Studio already received this Run.",
    });
    return { ok: true, isFresh: false };
  }
  const { endings } = looked;
  const before = spendingOf(catalogue, run);
  const reserved = await input.transaction.record(
    "spending.reserve",
    () => settleThenReserve({ catalogue, clock, signal, run, cost, endings }),
    (done) => {
      const back = spendingOf(catalogue, run);
      const isRight = done.ok
        ? back?.order === done.value.order &&
          back.ending === done.value.ending &&
          endings.every((other) => !costIsHeld(catalogue, other.run))
        : back?.order === before?.order && back?.ending === before?.ending;
      return Promise.resolve(isRight);
    },
  );
  return reserved.ok
    ? {
        ok: true,
        isFresh: before === undefined || before.ending === "not-sent",
      }
    : reserved;
}

async function settleAnswerFor(input: {
  readonly draw: SpendingDraw;
  readonly answer: ImageResult | InfographicAnswer;
  readonly isFresh: boolean;
}): Promise<SpendingSettleAnswer | null> {
  if (input.answer.kind !== "refused") return spendingAnswerOf(input.answer);
  const look = await input.draw.look(input.draw.run);
  if (look.kind === "not-sent" || lookIsSent(look))
    return spendingAnswerOf(look);
  return input.isFresh && look.kind === "in-doubt"
    ? { kind: "not-sent", causeCode: "refused" }
    : null;
}

export async function settleDrawSpending(input: {
  readonly transaction: SpendingChange;
  readonly catalogue: Catalogue;
  readonly clock: SpendingClock;
  readonly draw: SpendingDraw;
  readonly answer: ImageResult | InfographicAnswer;
  readonly isFresh: boolean;
  readonly signal: AbortSignal;
}): Promise<void> {
  const { run, cost } = input.draw;
  if (cost === null) {
    await input.transaction.notNeeded({
      effect: "spending.settle",
      reason: "This picture costs no money.",
    });
    return;
  }
  const existingRun = input.catalogue.run(run);
  if (
    existingRun.kind === "found" &&
    existingRun.value.kind !== "left" &&
    existingRun.value.spending !== undefined &&
    existingRun.value.spending.ending !== null &&
    existingRun.value.spending.ending !== "in-doubt"
  ) {
    await input.transaction.notNeeded({
      effect: "spending.settle",
      reason: "This Run's spending is already settled.",
    });
    return;
  }
  const settleInput = await settleAnswerFor(input);
  if (settleInput === null) {
    await input.transaction.notNeeded({
      effect: "spending.settle",
      reason:
        "The picture is still in progress or unsure, so the reservation stays open.",
    });
    return;
  }
  await input.transaction.record(
    "spending.settle",
    async () => {
      const settled = await settleSpending({
        catalogue: input.catalogue,
        clock: input.clock,
        signal: input.signal,
        run,
        cost,
        answer: settleInput,
      });
      return settled.ok
        ? { ok: true as const, value: settled.value }
        : { ok: false as const };
    },
    (ended) => {
      if (!ended.ok) return Promise.resolve(costIsHeld(input.catalogue, run));
      const settled = ended.value;
      if (settled === null) return Promise.resolve(true);
      const back = input.catalogue.run(run);
      return Promise.resolve(
        back.kind === "found" &&
          back.value.kind !== "left" &&
          back.value.spending !== undefined &&
          back.value.spending.ending === settled.ending &&
          back.value.spending.settleCost === settled.settleCost,
      );
    },
  );
}

function capNoticeSentence(
  summary: SpendingMonthTotal,
  projectedTotal: number,
  verb: string,
): string {
  if (summary.cap === null || !atCapLimit(projectedTotal, summary.cap))
    return "";
  const percent = Math.floor((projectedTotal * 100) / summary.cap);
  return ` Spending notice: ${verb} ${summary.month} to ${costLabelOf(projectedTotal)} of your ${costLabelOf(summary.cap)} cap (${String(percent)}%).`;
}

export async function spendingMessageAfterMake(input: {
  readonly wiring: Wiring;
  readonly catalogue: Catalogue;
  readonly draw: SpendingDraw;
  readonly pictureSaved: boolean;
}): Promise<string> {
  const { wiring, catalogue, pictureSaved } = input;
  const { run, cost } = input.draw;
  if (cost === null) return "";
  const summary = await readSpendingMonth({
    catalogue,
    clock: wiring.clock,
  });
  if (costIsHeld(catalogue, run)) {
    const reason = summary.ok ? "" : ` ${summary.message}`;
    return ` Spending: the cost of this Run is not settled yet, so its estimate still counts.${reason} The next drawn picture settles it.`;
  }
  if (!summary.ok) return ` Spending: ${summary.message}`;
  return pictureSaved
    ? capNoticeSentence(
        summary.value,
        summary.value.totalCost,
        "this picture brought",
      )
    : "";
}

type SpendingPlanData =
  | (ReturnType<typeof spendingMonthData> & {
      readonly wouldRefuse: string | null;
    })
  | { readonly status: "unreadable"; readonly message: string };

export async function spendingPlanSummary(input: {
  readonly wiring: Wiring;
  readonly catalogue: Catalogue;
  readonly draw: SpendingDraw;
}): Promise<{
  readonly data: SpendingPlanData | null;
  readonly notice: string;
}> {
  const { run, cost, look, studios } = input.draw;
  if (cost === null) return { data: null, notice: "" };
  const summary = await readSpendingMonth({
    catalogue: input.catalogue,
    clock: input.wiring.clock,
  });
  if (!summary.ok)
    return {
      data: { status: "unreadable", message: summary.message },
      notice: ` Spending: ${summary.message}`,
    };
  const looked = await lookBeforeDraw({
    catalogue: input.catalogue,
    clock: input.wiring.clock,
    look,
    studios,
    run,
    cost,
  });
  const base = spendingMonthData(summary.value);
  if (!looked.ok)
    return {
      data: { ...base, wouldRefuse: looked.message },
      notice: ` Spending: ${looked.message}`,
    };
  return {
    data: { ...base, wouldRefuse: null },
    notice:
      looked.kind === "sent"
        ? ""
        : capNoticeSentence(
            summary.value,
            looked.projectedCost,
            "this picture would bring",
          ),
  };
}
