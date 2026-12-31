import type { RunKey } from "../artifact/rules.ts";
import {
  memeRunKeyFor,
  nextRunNumber,
  parseMemeRun,
} from "../artifact/run-numbers.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import type { ActiveRunRecord } from "../catalogue/run-record.ts";
import type { ImageStudioPort } from "../shared/ports.ts";
import { memeRunFrom } from "./meme-flags.ts";
import {
  activeRemovePlanFor,
  formatRemoveCommand,
} from "./meme-remove-text.ts";
import {
  listMemeRunNames,
  notMemeRunText,
  runMatchesStudio,
} from "./meme-state.ts";
import type { CauseRefused } from "./preflight.ts";

export type TryAgainData = {
  readonly meme: string;
  readonly number: number;
  readonly from: string;
  readonly fromState?: "in-doubt" | "drawing";
  readonly note?: string;
};

export type TryAgainPlan = {
  readonly fromRun: RunKey;
  readonly fromRecord: ActiveRunRecord;
  readonly nextRun: RunKey;
  readonly askedBy: string;
  readonly tryAgain: TryAgainData;
};

export async function resolveTryAgain(
  catalogue: Catalogue,
  rawFrom: string,
  conceptCount: number,
): Promise<
  | { readonly ok: true; readonly value: TryAgainPlan }
  | CauseRefused<
      | "DOMAIN_CONCEPT_UNREADABLE"
      | "DOMAIN_RUN_KEY_INVALID"
      | "DOMAIN_RUN_UNKNOWN"
      | "DOMAIN_RUN_USED"
      | "DOMAIN_STATE_UNREADABLE"
    >
> {
  if (conceptCount !== 1)
    return {
      ok: false,
      causeCode: "DOMAIN_CONCEPT_UNREADABLE",
      message: `--try-again takes exactly one --concept (got ${String(conceptCount)}).`,
    };
  const parsed = memeRunFrom(rawFrom);
  if (!parsed.ok) return parsed;
  const fromRun = parsed.run;
  const record = catalogue.run(fromRun);
  if (record.kind === "missing")
    return {
      ok: false,
      causeCode: "DOMAIN_RUN_UNKNOWN",
      message: `No meme Run ${fromRun.text} is in user state.`,
    };
  if (record.kind === "unreadable")
    return {
      ok: false,
      causeCode: "DOMAIN_STATE_UNREADABLE",
      message: record.reason,
    };
  if (record.value.kind === "infographic")
    return {
      ok: false,
      causeCode: "DOMAIN_RUN_USED",
      message: `${notMemeRunText(fromRun)} --try-again starts only from a meme Run.`,
    };
  if (record.value.kind === "left")
    return {
      ok: false,
      causeCode: "DOMAIN_RUN_USED",
      message: `Run ${fromRun.text} was removed, so --try-again cannot start from it. Start from a surviving try or run meme make plan for a new meme.`,
    };
  const mark = await activeRemovePlanFor(catalogue, fromRun);
  if (!mark.ok) return mark;
  if (mark.mark !== null)
    return {
      ok: false,
      causeCode: "DOMAIN_RUN_USED",
      message: `Run ${fromRun.text} is being removed. Finish it with: ${formatRemoveCommand(mark.mark)}`,
    };
  const listed = await listMemeRunNames(catalogue);
  if (!listed.ok) return listed;
  const fromTry = parseMemeRun(fromRun);
  const number = nextRunNumber({
    meme: fromTry.meme,
    runNames: listed.runs,
    artifactNames: listed.artifacts,
    floor: fromTry.number,
  });
  const nextKey = memeRunKeyFor(fromTry.meme, number);
  if (!nextKey.ok)
    return {
      ok: false,
      causeCode: "DOMAIN_RUN_KEY_INVALID",
      message: `${nextKey.cause}. ${nextKey.repair}`,
    };
  return {
    ok: true,
    value: {
      fromRun,
      fromRecord: record.value,
      nextRun: nextKey.value,
      askedBy: record.value.askedBy,
      tryAgain: {
        meme: fromTry.meme.text,
        number,
        from: fromRun.text,
      },
    },
  };
}

export async function tryAgainState(
  plan: TryAgainPlan,
  studio: ImageStudioPort,
): Promise<TryAgainData> {
  if (
    studio.capabilities.kind !== "draw" ||
    !runMatchesStudio(plan.fromRecord, studio)
  )
    return plan.tryAgain;
  const looked = await studio.look(plan.fromRun);
  if (looked.kind === "in-doubt")
    return {
      ...plan.tryAgain,
      fromState: "in-doubt",
      note: `Earlier try ${plan.fromRun.text} is in doubt and may already have been paid for. Look at the image Studio's usage page first before saying yes.`,
    };
  if (looked.kind === "drawing")
    return {
      ...plan.tryAgain,
      fromState: "drawing",
      note: `Earlier try ${plan.fromRun.text} is still being drawn. Wait for it to finish before saying yes.`,
    };
  return plan.tryAgain;
}
