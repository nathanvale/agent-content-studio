import type { RecordedEffect } from "agent-cli-kernel";
import type { Catalogue } from "../catalogue/catalogue.ts";
import type { MemeRemovePlan } from "../catalogue/run-record.ts";
import type { KeepPort } from "../shared/ports.ts";
import { changeRunWithSpendingLock } from "../spending/change.ts";
import { settleSpending } from "../spending/store.ts";
import { checkDrawRefusal, type RunStudios } from "./meme-remove-checks.ts";
import type { imageStudioAdapterOf } from "./meme-studio.ts";
import { leftPlaces } from "./meme-remove-left.ts";
import {
  binAllDriveCopies,
  removeAllArtifactRecords,
  removeAllReactions,
  removeAllStatePaths,
  removeAllStudioRuns,
  writeLeftRunRecords,
} from "./meme-remove-places.ts";
import { readLeftRunsText } from "./meme-remove-plans.ts";
import {
  recordRemoveStep,
  removeEffects,
  type RemoveEffect,
  type RemoveTransaction,
} from "./meme-remove-step.ts";
import {
  inspectRemoveRuns,
  type ActiveTryPlan,
  type RemoveRunsCause,
  type RemoveRunsPlan,
} from "./meme-remove-runs.ts";
import {
  handedInPlaceOf,
  otherPlacesList,
  type LeftPlaceItem,
  type RefusedPlace,
  type RemovePlaceItem,
  type RemoveReport,
} from "./meme-remove-text.ts";
import { spendingAnswerWithFolder } from "./spending-look.ts";
import type { Wiring } from "./wiring.ts";

export type RemoveEnding =
  | { readonly kind: "not-run" }
  | { readonly kind: "threw"; readonly reason: string }
  | {
      readonly kind: "refused";
      readonly causeCode:
        | RemoveRunsCause
        | "DOMAIN_YES_MISMATCH"
        | "DOMAIN_CHANGE_HELD"
        | "DOMAIN_STEP_FAILED"
        | "DOMAIN_SPENDING_UNREADABLE"
        | "DOMAIN_SPENDING_REFUSED";
      readonly message: string;
    }
  | { readonly kind: "done"; readonly report: RemoveReport }
  | { readonly kind: "stopped"; readonly report: RemoveReport };

type RemoveRunPlan = {
  readonly wiring: Wiring;
  readonly catalogue: Catalogue;
  readonly studios: RunStudios;
  readonly readStudio: () => ReturnType<typeof imageStudioAdapterOf>;
  readonly keep: KeepPort | null;
  readonly keepEffect: { current: RecordedEffect<RemoveEffect> | undefined };
  readonly targetRaw: string;
  readonly onlyThisTry: boolean;
  readonly yes: string;
  readonly lockedRuns: readonly string[];
  readonly signal: AbortSignal;
};

function sameLockedRuns(
  locked: readonly string[],
  fresh: RemoveRunsPlan,
): boolean {
  if (locked.length !== fresh.tries.length) return false;
  const set = new Set(locked);
  return fresh.tries.every((entry) => set.has(entry.run.text));
}

async function settleOpenTries(
  transaction: RemoveTransaction,
  input: RemoveRunPlan,
  activeTries: readonly ActiveTryPlan[],
): Promise<RefusedPlace | null> {
  const openTries = activeTries.filter(
    ({ record }) =>
      record.spending?.ending === null ||
      record.spending?.ending === "in-doubt",
  );
  if (openTries.length === 0) {
    await transaction.notNeeded({
      effect: "remove.1-settle",
      reason: "No try in scope has a cost still to settle.",
    });
    return null;
  }
  const { catalogue, studios } = input;
  return recordRemoveStep(transaction, {
    effect: "remove.1-settle",
    place: "spending",
    run: openTries[0]?.run.text ?? "",
    work: async () => {
      for (const { run, record } of openTries) {
        if (record.spending === undefined) continue;
        const studio = studios.get(run.text);
        if (studio === undefined)
          return {
            place: "image-studio",
            run: run.text,
            cause: `Run ${run.text} has no matching image Studio`,
            repair: "Run the same meme remove command again.",
          };
        const looked = await studio.look(run);
        const answer =
          looked.kind === "drawing"
            ? null
            : await spendingAnswerWithFolder(studio, run, looked);
        if (answer === null)
          return {
            place: "image-studio",
            run: run.text,
            cause: `Run ${run.text} cannot be settled while the image Studio answers ${looked.kind}`,
            repair:
              "Run meme look, then run the same meme remove command again.",
          };
        const settled = await settleSpending({
          catalogue,
          clock: input.wiring.clock,
          signal: input.signal,
          run,
          cost: record.spending.reserveCost,
          answer,
        });
        if (!settled.ok)
          return {
            place: "spending",
            run: run.text,
            cause: settled.message,
            repair: "Run the same meme remove command again.",
          };
      }
      return null;
    },
    notConfirmed: () => {
      const still = openTries.find(({ run }) => {
        const back = catalogue.run(run);
        return (
          back.kind !== "found" ||
          (back.value.kind === "active" && back.value.spending?.ending === null)
        );
      });
      return still === undefined
        ? undefined
        : `The spending reservation of ${still.run.text} is still open`;
    },
  });
}

async function writeAnchorMark(
  transaction: RemoveTransaction,
  input: RemoveRunPlan,
  fresh: RemoveRunsPlan,
  anchor: ActiveTryPlan,
): Promise<RefusedPlace | null> {
  const { catalogue, wiring, signal } = input;
  const { run, runPath } = anchor;
  const isMarked = () => {
    const back = catalogue.run(run);
    return (
      back.kind === "found" &&
      back.value.kind === "active" &&
      back.value.removeMark?.yes === fresh.fingerprint
    );
  };
  if (isMarked()) {
    await transaction.notNeeded({
      effect: "remove.2-mark",
      reason: "The removal marker is already recorded.",
    });
    return null;
  }
  const removeMark: MemeRemovePlan = {
    yes: fresh.fingerprint,
    runs: fresh.tries.map((entry) => entry.run),
    target: fresh.target,
    onlyThisTry: fresh.onlyThisTry,
    unfinishedCopies: fresh.unfinishedCopies,
    privateFolder: fresh.privateFolder,
  };
  return recordRemoveStep(transaction, {
    effect: "remove.2-mark",
    place: "run-record",
    run: run.text,
    work: async () => {
      const written = await changeRunWithSpendingLock({
        catalogue,
        clock: wiring.clock,
        signal,
        run,
        change: (latest) =>
          latest.kind === "active" ? { ...latest, removeMark } : latest,
      });
      return written.ok
        ? null
        : {
            place: "run-record",
            run: run.text,
            path: runPath,
            cause: written.message,
            repair: "Run the same meme remove command again.",
          };
    },
    notConfirmed: () =>
      isMarked()
        ? undefined
        : `Could not confirm the removal marker on ${runPath}`,
  });
}

function leftPlacesOf(tries: RemoveRunsPlan["tries"]): LeftPlaceItem[] {
  return tries.flatMap((entry) => {
    if (entry.kind === "active") return [];
    const { run, runPath, handedInPath } = entry;
    const shrunk = {
      place: "run-record",
      run: run.text,
      path: runPath,
      detail: `Shrunk Run record for ${run.text}`,
    };
    return handedInPath === null
      ? [shrunk]
      : [shrunk, handedInPlaceOf(run.text, handedInPath)];
  });
}

type FreshPlan =
  | { readonly ok: true; readonly plan: RemoveRunsPlan }
  | Extract<RemoveEnding, { readonly kind: "refused" }>;

async function freshPlanFor(input: RemoveRunPlan): Promise<FreshPlan> {
  const inspected = await inspectRemoveRuns(
    input.wiring,
    input.catalogue,
    input.targetRaw,
    input.onlyThisTry,
    input.readStudio,
  );
  if (!inspected.ok) return { ...inspected, kind: "refused" };
  const { plan } = inspected;
  const mismatch = (message: string) =>
    ({
      kind: "refused",
      causeCode: "DOMAIN_YES_MISMATCH",
      message: `${message} Run meme remove plan for a fresh yes.`,
    }) as const;
  if (!sameLockedRuns(input.lockedRuns, plan))
    return mismatch("The tries in scope changed before this command ran.");
  if (!plan.alreadyComplete && plan.fingerprint !== input.yes)
    return mismatch("The meme or its copies changed before this command ran.");
  return { ok: true, plan };
}

export async function runMemeRemove(
  transaction: RemoveTransaction,
  input: RemoveRunPlan,
): Promise<RemoveEnding> {
  const checked = await freshPlanFor(input);
  if (!("plan" in checked)) return checked;
  const fresh = checked.plan;
  const { catalogue, studios } = input;
  const activeTries: readonly ActiveTryPlan[] = fresh.tries.flatMap((entry) =>
    entry.kind === "active" ? [entry] : [],
  );
  const removed: RemovePlaceItem[] = [];
  const left = leftPlacesOf(fresh.tries);
  const doneRuns = new Set<string>(left.map((entry) => entry.run));
  const reportWith = async (
    failedPlace: RefusedPlace | null,
  ): Promise<RemoveReport> => ({
    target: fresh.target.text,
    meme: fresh.meme.text,
    onlyThisTry: fresh.onlyThisTry,
    runs: fresh.tries.map((entry) => entry.run.text),
    removed,
    left,
    cannotReach: otherPlacesList(fresh.tries),
    warnings: [
      ...new Set([
        ...fresh.warnings,
        ...(fresh.onlyThisTry
          ? []
          : await readLeftRunsText(
              catalogue,
              fresh.meme,
              fresh.tries.map((entry) => entry.run),
            )),
      ]),
    ],
    yesCommand: fresh.yesCommand,
    failedPlace,
  });
  const anchor = activeTries.at(-1);
  if (anchor === undefined) {
    const reason = "Every try in scope was already removed.";
    for (const effect of removeEffects)
      await transaction.notNeeded({ effect, reason });
    return { kind: "done", report: await reportWith(null) };
  }
  const drawing = await checkDrawRefusal(activeTries, studios);
  if (drawing !== null) return { ...drawing, kind: "refused" };
  const steps: readonly (() => Promise<RefusedPlace | null>)[] = [
    () => settleOpenTries(transaction, input, activeTries),
    () => writeAnchorMark(transaction, input, fresh, anchor),
    () => binAllDriveCopies(transaction, input, activeTries, removed, left),
    () =>
      removeAllReactions(
        transaction,
        fresh.privateFolder,
        activeTries,
        removed,
      ),
    () => removeAllStudioRuns(transaction, studios, activeTries, removed, left),
    () => removeAllStatePaths(transaction, catalogue, activeTries, removed),
    () =>
      removeAllArtifactRecords(transaction, catalogue, activeTries, removed),
    () =>
      writeLeftRunRecords(
        transaction,
        input,
        activeTries,
        removed,
        left,
        doneRuns,
      ),
  ];
  for (const [index, step] of steps.entries()) {
    const failedPlace = await step();
    if (failedPlace === null) continue;
    left.push(
      ...leftPlaces({
        catalogue,
        privateFolder: fresh.privateFolder,
        tries: activeTries,
        doneRuns,
        removed,
        left,
        studioDone: index > removeEffects.indexOf("remove.5-studio"),
      }),
    );
    return { kind: "stopped", report: await reportWith(failedPlace) };
  }
  return { kind: "done", report: await reportWith(null) };
}
