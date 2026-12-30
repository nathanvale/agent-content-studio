import type { RunKey } from "../artifact/rules.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import type { ImageRequest } from "../concept/rules.ts";
import type {
  ImageLook,
  ImageResult,
  ImageStudioPort,
} from "../shared/ports.ts";
import { atCapLimit, centsToCost } from "../spending/cost.ts";
import { costLabelOf } from "../spending/rules.ts";
import type {
  SpendingClock,
  SpendingMonthTotal,
  SpendingSettleAnswer,
} from "../spending/rules.ts";
import {
  checkSpendingReserve,
  listOpenSpendingRuns,
  readSpendingMonth,
  reserveSpending,
  settleSpending,
} from "../spending/store.ts";
import type { SpendingErrorCode } from "../spending/store.ts";
import { spendingMonthData } from "./spending-month.ts";
import type { Wiring } from "./wiring.ts";

export type MemeSpendingChange = {
  record<T>(
    effect:
      | "meme.begin"
      | "spending.reserve"
      | "image.ask"
      | "spending.settle"
      | "record.preview",
    operation: () => Promise<T>,
    readBack: (result: T) => Promise<boolean>,
  ): Promise<T>;
  notNeeded(input: {
    readonly effect:
      | "spending.reserve"
      | "image.ask"
      | "spending.settle"
      | "record.preview";
    readonly reason: string;
  }): Promise<void>;
};

function drawCostOf(
  studio: ImageStudioPort,
  request: ImageRequest,
): number | null {
  return studio.capabilities.kind === "draw"
    ? centsToCost(studio.capabilities.estimateUsCents[request.size])
    : null;
}

function costIsHeld(catalogue: Catalogue, run: RunKey): boolean {
  const back = catalogue.run(run);
  return (
    back.kind === "found" &&
    back.value.spending !== undefined &&
    back.value.spending.ending === null
  );
}

function settleInputFrom(
  answer: ImageResult | ImageLook,
  lookAfterRefused?: ImageLook,
): SpendingSettleAnswer | null {
  const effective =
    answer.kind === "refused" && lookAfterRefused !== undefined
      ? lookAfterRefused
      : answer;
  switch (effective.kind) {
    case "not-sent":
      return { kind: "not-sent", causeCode: "not-sent" };
    case "done":
      return effective.form === "drawn"
        ? { kind: "done", realCost: centsToCost(effective.usage.usCents) }
        : null;
    case "blocked":
      return { kind: "blocked" };
    case "failed":
      return {
        kind: "failed",
        sent: effective.sent,
        paid: effective.paid,
        usageCost:
          effective.usage === null
            ? null
            : centsToCost(effective.usage.usCents),
        causeCode: effective.causeCode,
      };
    case "in-doubt":
      return { kind: "in-doubt", causeCode: effective.causeCode };
    case "drawing":
    case "waiting":
    case "refused":
      return null;
    default: {
      const unhandled: never = effective;
      return unhandled;
    }
  }
}

async function inspectOtherOpenRuns(input: {
  readonly catalogue: Catalogue;
  readonly studio: ImageStudioPort;
  readonly run: RunKey;
  readonly settle: {
    readonly clock: SpendingClock;
    readonly cost: number;
    readonly signal: AbortSignal;
  } | null;
}): Promise<
  | { readonly ok: true; readonly canSettle: boolean }
  | {
      readonly ok: false;
      readonly causeCode: SpendingErrorCode;
      readonly message: string;
    }
> {
  const openRuns = await listOpenSpendingRuns({
    catalogue: input.catalogue,
    run: input.run,
  });
  if (!openRuns.ok) return openRuns;
  let canSettle = false;
  for (const other of openRuns.value) {
    const otherLook = await input.studio.look(other.run);
    if (otherLook.kind === "drawing")
      return {
        ok: false,
        causeCode: "DOMAIN_CHANGE_HELD",
        message: `Run ${other.run.text} is currently drawing a picture. Wait for it to finish, then run this command again.`,
      };
    if (otherLook.kind === "not-sent") continue;
    const settleInput = settleInputFrom(otherLook);
    if (settleInput === null) continue;
    canSettle = true;
    if (input.settle !== null) {
      const settled = await settleSpending({
        catalogue: input.catalogue,
        clock: input.settle.clock,
        signal: input.settle.signal,
        run: other.run,
        cost: other.spending?.reserveCost ?? input.settle.cost,
        answer: settleInput,
      });
      if (!settled.ok) return settled;
    }
  }
  return { ok: true, canSettle };
}

export async function preflightDrawSpending(input: {
  readonly wiring: Wiring;
  readonly catalogue: Catalogue;
  readonly studio: ImageStudioPort;
  readonly request: ImageRequest;
}): Promise<
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly causeCode: SpendingErrorCode;
      readonly message: string;
    }
> {
  const cost = drawCostOf(input.studio, input.request);
  if (cost === null) return { ok: true };
  const initialLook = await input.studio.look(input.request.run);
  if (initialLook.kind !== "not-sent") return { ok: true };
  const others = await inspectOtherOpenRuns({
    catalogue: input.catalogue,
    studio: input.studio,
    run: input.request.run,
    settle: null,
  });
  if (!others.ok) return others;
  if (others.canSettle) return { ok: true };
  const checked = await checkSpendingReserve({
    catalogue: input.catalogue,
    clock: input.wiring.clock,
    run: input.request.run,
    cost,
  });
  return checked.ok ? { ok: true } : checked;
}

export async function reserveDrawSpending(input: {
  readonly transaction: MemeSpendingChange;
  readonly catalogue: Catalogue;
  readonly clock: SpendingClock;
  readonly studio: ImageStudioPort;
  readonly request: ImageRequest;
  readonly signal: AbortSignal;
}): Promise<
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly causeCode: SpendingErrorCode;
      readonly message: string;
    }
> {
  const cost = drawCostOf(input.studio, input.request);
  if (cost === null) {
    await input.transaction.notNeeded({
      effect: "spending.reserve",
      reason: "A handed-in picture has no spending.",
    });
    return { ok: true };
  }
  const initialLook = await input.studio.look(input.request.run);
  if (initialLook.kind !== "not-sent") {
    await input.transaction.notNeeded({
      effect: "spending.reserve",
      reason: "The image Studio already received this Run.",
    });
    return { ok: true };
  }
  const others = await inspectOtherOpenRuns({
    catalogue: input.catalogue,
    studio: input.studio,
    run: input.request.run,
    settle: { clock: input.clock, cost, signal: input.signal },
  });
  if (!others.ok) return others;
  const checked = await checkSpendingReserve({
    catalogue: input.catalogue,
    clock: input.clock,
    run: input.request.run,
    cost,
  });
  if (!checked.ok) return checked;
  let refusal: {
    readonly ok: false;
    readonly causeCode: SpendingErrorCode;
    readonly message: string;
  } | null = null;
  await input.transaction.record(
    "spending.reserve",
    async () => {
      const reserved = await reserveSpending({
        catalogue: input.catalogue,
        clock: input.clock,
        signal: input.signal,
        run: input.request.run,
        cost,
      });
      if (!reserved.ok) {
        refusal = reserved;
        return null;
      }
      return reserved.value;
    },
    (reserved) => {
      if (reserved === null)
        return Promise.resolve(!costIsHeld(input.catalogue, input.request.run));
      const back = input.catalogue.run(input.request.run);
      return Promise.resolve(
        back.kind === "found" &&
          back.value.spending !== undefined &&
          back.value.spending.count === reserved.count &&
          back.value.spending.ending === null,
      );
    },
  );
  return refusal ?? { ok: true };
}

export async function settleDrawSpending(input: {
  readonly transaction: MemeSpendingChange;
  readonly catalogue: Catalogue;
  readonly clock: SpendingClock;
  readonly studio: ImageStudioPort;
  readonly run: RunKey;
  readonly request: ImageRequest;
  readonly answer: ImageResult;
  readonly signal: AbortSignal;
}): Promise<void> {
  const cost = drawCostOf(input.studio, input.request);
  if (cost === null) {
    await input.transaction.notNeeded({
      effect: "spending.settle",
      reason: "A handed-in picture has no spending.",
    });
    return;
  }
  const existingRun = input.catalogue.run(input.run);
  if (
    existingRun.kind === "found" &&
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
  const lookAfterRefused =
    input.answer.kind === "refused"
      ? await input.studio.look(input.run)
      : undefined;
  const settleInput = settleInputFrom(input.answer, lookAfterRefused);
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
        run: input.run,
        cost,
        answer: settleInput,
      });
      return settled.ok
        ? { ok: true as const, value: settled.value }
        : { ok: false as const };
    },
    (ended) => {
      if (!ended.ok)
        return Promise.resolve(costIsHeld(input.catalogue, input.run));
      const settled = ended.value;
      if (settled === null) return Promise.resolve(true);
      const back = input.catalogue.run(input.run);
      return Promise.resolve(
        back.kind === "found" &&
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
  readonly studio: ImageStudioPort;
  readonly run: RunKey;
  readonly pictureSaved: boolean;
}): Promise<string> {
  const { wiring, catalogue, studio, run, pictureSaved } = input;
  if (studio.capabilities.kind !== "draw") return "";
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
  readonly studio: ImageStudioPort;
  readonly run: RunKey;
  readonly usCents: number | null;
}): Promise<{
  readonly data: SpendingPlanData | null;
  readonly notice: string;
}> {
  if (input.studio.capabilities.kind !== "draw" || input.usCents === null)
    return { data: null, notice: "" };
  const cost = centsToCost(input.usCents);
  const summary = await readSpendingMonth({
    catalogue: input.catalogue,
    clock: input.wiring.clock,
  });
  if (!summary.ok)
    return {
      data: { status: "unreadable", message: summary.message },
      notice: ` Spending: ${summary.message}`,
    };
  const checked = await checkSpendingReserve({
    catalogue: input.catalogue,
    clock: input.wiring.clock,
    run: input.run,
    cost,
  });
  const base = spendingMonthData(summary.value);
  const others = await inspectOtherOpenRuns({
    catalogue: input.catalogue,
    studio: input.studio,
    run: input.run,
    settle: null,
  });
  if (!checked.ok && !(others.ok && others.canSettle))
    return {
      data: { ...base, wouldRefuse: checked.message },
      notice: ` Spending: ${checked.message}`,
    };
  return {
    data: { ...base, wouldRefuse: null },
    notice: capNoticeSentence(
      summary.value,
      summary.value.totalCost + cost,
      "this picture would bring",
    ),
  };
}
