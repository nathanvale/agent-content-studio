import type { RunKey } from "../artifact/rules.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import type { RunRecord } from "../catalogue/run-record.ts";
import type {
  ImageLook,
  ImageResult,
  InfographicAnswer,
  InfographicLook,
  RecordedImageStudio,
} from "../shared/ports.ts";
import { centsToCost } from "../spending/cost.ts";
import type { SpendingClock, SpendingSettleAnswer } from "../spending/rules.ts";
import {
  checkSpendingReserve,
  listOpenSpendingRuns,
} from "../spending/store.ts";
import type { SpendingErrorCode } from "../spending/store.ts";
import { stepResult } from "./preflight.ts";

export type SpendingRefusal = {
  readonly ok: false;
  readonly causeCode: SpendingErrorCode;
  readonly message: string;
};

export type LookAtRun = (run: RunKey) => Promise<ImageLook | InfographicLook>;

export type SpendingStudio = {
  readonly name: string;
  readonly look: LookAtRun;
};

export type OtherEnding = {
  readonly run: RunKey;
  readonly answer: SpendingSettleAnswer;
};

export function spendingAnswerOf(
  answer: ImageResult | InfographicAnswer | InfographicLook,
): SpendingSettleAnswer | null {
  switch (answer.kind) {
    case "not-sent":
      return { kind: "not-sent", causeCode: "not-sent" };
    case "done":
      return "usage" in answer && answer.usage !== null
        ? { kind: "done", realCost: centsToCost(answer.usage.usCents) }
        : null;
    case "blocked":
      return { kind: "blocked" };
    case "failed":
      return {
        kind: "failed",
        sent: answer.sent,
        paid: answer.paid,
        usageCost:
          answer.usage === null ? null : centsToCost(answer.usage.usCents),
        causeCode: answer.causeCode,
      };
    case "in-doubt":
      return { kind: "in-doubt", causeCode: answer.causeCode };
    case "not-taken":
    case "limit":
    case "sign-in":
      return { kind: "not-sent", causeCode: answer.kind };
    case "drawing":
    case "waiting":
    case "refused":
      return null;
    default: {
      const unhandled: never = answer;
      return unhandled;
    }
  }
}

export async function spendingAnswerWithFolder(
  studio: Pick<RecordedImageStudio, "hasRunFolder">,
  run: RunKey,
  look: ImageLook,
): Promise<SpendingSettleAnswer | null> {
  return look.kind === "not-sent" && !(await studio.hasRunFolder(run))
    ? { kind: "in-doubt", causeCode: "no-run-folder" }
    : spendingAnswerOf(look);
}

export function lookIsSent(look: ImageLook | InfographicLook): boolean {
  switch (look.kind) {
    case "done":
    case "blocked":
      return true;
    case "failed":
      return look.sent !== false;
    case "in-doubt":
      return look.sent === true;
    case "not-sent":
    case "drawing":
    case "waiting":
      return false;
    default: {
      const unhandled: never = look;
      return unhandled;
    }
  }
}

function studioOf(record: RunRecord): string | null {
  switch (record.kind) {
    case "left":
      return null;
    case "infographic":
      return record.studio;
    case "active":
      return record.imageStudio.kind === "studio"
        ? record.imageStudio.studio
        : null;
    default: {
      const unhandled: never = record;
      return unhandled;
    }
  }
}

async function lookAtItsStudio(
  studios: readonly SpendingStudio[],
  record: RunRecord,
): Promise<"drawing" | SpendingSettleAnswer | null> {
  const studio = studioOf(record);
  const [only, ...rest] = studios.filter(({ name }) => name === studio);
  if (only === undefined || rest.length > 0) return null;
  const looked = await stepResult(async () => {
    const look = await only.look(record.run);
    if (look.kind === "drawing") return look.kind;
    return lookIsSent(look) ? spendingAnswerOf(look) : null;
  });
  return looked.ok ? looked.value : null;
}

async function otherEndings(input: {
  readonly catalogue: Catalogue;
  readonly studios: readonly SpendingStudio[];
  readonly run: RunKey;
}): Promise<
  | { readonly ok: true; readonly endings: readonly OtherEnding[] }
  | SpendingRefusal
> {
  const openRuns = await listOpenSpendingRuns(input);
  if (!openRuns.ok) return openRuns;
  const endings: OtherEnding[] = [];
  for (const record of openRuns.value) {
    const { run } = record;
    const answer = await lookAtItsStudio(input.studios, record);
    if (answer === "drawing")
      return {
        ok: false,
        causeCode: "DOMAIN_CHANGE_HELD",
        message: `Run ${run.text} is currently drawing a picture. Wait for it to finish, then run this command again.`,
      };
    if (answer !== null) endings.push({ run, answer });
  }
  return { ok: true, endings };
}

export async function lookBeforeDraw(input: {
  readonly catalogue: Catalogue;
  readonly clock: SpendingClock;
  readonly look: LookAtRun;
  readonly studios: readonly SpendingStudio[];
  readonly run: RunKey;
  readonly cost: number;
}): Promise<
  | { readonly ok: true; readonly kind: "sent" }
  | {
      readonly ok: true;
      readonly kind: "may-draw";
      readonly endings: readonly OtherEnding[];
      readonly projectedCost: number;
    }
  | SpendingRefusal
> {
  if (lookIsSent(await input.look(input.run)))
    return { ok: true, kind: "sent" };
  const others = await otherEndings(input);
  if (!others.ok) return others;
  const checked = await checkSpendingReserve({
    ...input,
    endings: new Map(
      others.endings.map(({ run, answer }) => [run.text, answer]),
    ),
  });
  return checked.ok
    ? {
        ok: true,
        kind: "may-draw",
        endings: others.endings,
        projectedCost: checked.value.projectedCost,
      }
    : checked;
}
