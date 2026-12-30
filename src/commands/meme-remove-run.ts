import type { RecordedEffect } from "agent-cli-kernel";
import type { Catalogue } from "../catalogue/catalogue.ts";
import type { ImageStudioPort, KeepPort } from "../shared/ports.ts";
import { writeRunWithSpendingLock } from "../spending/change.ts";
import { settleSpending } from "../spending/store.ts";
import { checkDrawRefusal } from "./meme-remove-checks.ts";
import {
  binAllDriveCopies,
  removeAllArtifactRecords,
  removeAllReactions,
  removeAllStatePaths,
  removeAllStudioRuns,
  removeEffects,
  writeLeftRunRecords,
  type RemoveEffect,
  type RemoveTransaction,
} from "./meme-remove-places.ts";
import {
  inspectRemoveRuns,
  type ActiveTryPlan,
  type RemoveRunsCause,
  type RemoveRunsPlan,
} from "./meme-remove-runs.ts";
import {
  otherPlacesList,
  type LeftPlaceItem,
  type RefusedPlace,
  type RemovePlaceItem,
  type RemoveReport,
} from "./meme-remove-text.ts";
import { spendingAnswerOf } from "./spending-look.ts";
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
  readonly studio: ImageStudioPort;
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

function collectRemainingLeft(
  tries: readonly ActiveTryPlan[],
  doneRuns: ReadonlySet<string>,
  left: LeftPlaceItem[],
): void {
  for (const { run, runPath } of tries)
    if (!doneRuns.has(run.text))
      left.push({
        place: "run-record",
        run: run.text,
        path: runPath,
        detail: "Run record still active (removal not finished)",
      });
}

async function settleOpenTries(
  transaction: RemoveTransaction,
  input: RemoveRunPlan,
  activeTries: readonly ActiveTryPlan[],
): Promise<RefusedPlace | null> {
  const openTries = activeTries.filter(
    (entry) => entry.record.spending?.ending === null,
  );
  if (openTries.length === 0) {
    await transaction.notNeeded({
      effect: "remove.1-settle",
      reason: "No try in scope has an open spending reservation.",
    });
    return null;
  }
  let failed: RefusedPlace | null = null;
  await transaction.record(
    "remove.1-settle",
    async () => {
      for (const entry of openTries) {
        const spending = entry.record.spending;
        if (spending === undefined) continue;
        const looked = await input.studio.look(entry.run);
        if (looked.kind === "drawing") {
          failed = {
            place: "image-studio",
            run: entry.run.text,
            cause: `Run ${entry.run.text} is currently being drawn`,
            repair:
              "Wait for it to finish drawing, then run the same meme remove command again.",
          };
          return { ok: false as const };
        }
        const answer = spendingAnswerOf(looked);
        if (answer === null) {
          failed = {
            place: "spending",
            run: entry.run.text,
            cause: `Run ${entry.run.text} cannot be settled from studio state ${looked.kind}`,
            repair:
              "Run meme look and then run the same meme remove command again.",
          };
          return { ok: false as const };
        }
        const settled = await settleSpending({
          catalogue: input.catalogue,
          clock: input.wiring.clock,
          signal: input.signal,
          run: entry.run,
          cost: spending.reserveCost,
          answer,
        });
        if (!settled.ok) {
          failed = {
            place: "spending",
            run: entry.run.text,
            cause: settled.message,
            repair: "Run the same meme remove command again.",
          };
          return { ok: false as const };
        }
      }
      return { ok: true as const };
    },
    (result) => {
      return Promise.resolve(
        result.ok &&
          openTries.every((entry) => {
            const back = input.catalogue.run(entry.run);
            return (
              back.kind === "found" &&
              (back.value.kind === "left" ||
                back.value.spending === undefined ||
                back.value.spending.ending !== null)
            );
          }),
      );
    },
  );
  return failed;
}

async function writeAnchorMark(
  transaction: RemoveTransaction,
  input: RemoveRunPlan,
  fresh: RemoveRunsPlan,
  anchor: ActiveTryPlan,
): Promise<RefusedPlace | null> {
  const { catalogue, wiring, signal } = input;
  const failed = {
    place: "run-record",
    run: anchor.run.text,
    path: anchor.runPath,
    cause: `Could not confirm the removal marker on ${anchor.runPath}`,
    repair: "Run the same meme remove command again.",
  };
  const latest = catalogue.run(anchor.run);
  if (latest.kind !== "found" || latest.value.kind !== "active") return failed;
  if (latest.value.removeMark?.yes === fresh.fingerprint) {
    await transaction.notNeeded({
      effect: "remove.2-mark",
      reason: "The removal marker is already recorded.",
    });
    return null;
  }
  const record = {
    ...latest.value,
    removeMark: {
      yes: fresh.fingerprint,
      runs: fresh.tries.map((entry) => entry.run),
      target: fresh.target,
      onlyThisTry: fresh.onlyThisTry,
      unfinishedCopies: fresh.unfinishedCopies,
    },
  };
  let confirmed = false;
  await transaction.record(
    "remove.2-mark",
    () =>
      writeRunWithSpendingLock({
        catalogue,
        clock: wiring.clock,
        signal,
        record,
      }),
    (written) => {
      if (!written.ok) return Promise.resolve(false);
      const back = catalogue.run(anchor.run);
      confirmed =
        back.kind === "found" &&
        back.value.kind === "active" &&
        back.value.removeMark?.yes === fresh.fingerprint;
      return Promise.resolve(confirmed);
    },
  );
  return confirmed ? null : failed;
}

function leftPlacesOf(tries: RemoveRunsPlan["tries"]): LeftPlaceItem[] {
  return tries
    .filter((entry) => entry.kind === "left")
    .map((entry) => ({
      place: "run-record",
      run: entry.run.text,
      path: entry.runPath,
      detail: `Shrunk Run record for ${entry.run.text}`,
    }));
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
  const { catalogue, studio, wiring } = input;
  const activeTries: readonly ActiveTryPlan[] = fresh.tries.flatMap((entry) =>
    entry.kind === "active" ? [entry] : [],
  );
  const removed: RemovePlaceItem[] = [];
  const left = leftPlacesOf(fresh.tries);
  const doneRuns = new Set<string>(left.map((entry) => entry.run));
  const reportWith = (failedPlace: RefusedPlace | null): RemoveReport => ({
    target: fresh.target.text,
    meme: fresh.meme.text,
    onlyThisTry: fresh.onlyThisTry,
    runs: fresh.tries.map((entry) => entry.run.text),
    removed,
    left,
    cannotReach: otherPlacesList(
      activeTries.some((entry) => entry.record.imageStudio.kind === "studio"),
    ),
    warnings: fresh.warnings,
    yesCommand: fresh.yesCommand,
    failedPlace,
  });
  const anchor = activeTries.at(-1);
  if (anchor === undefined) {
    const reason = "Every try in scope was already removed.";
    for (const effect of removeEffects)
      await transaction.notNeeded({ effect, reason });
    return { kind: "done", report: reportWith(null) };
  }
  const drawing = await checkDrawRefusal(activeTries, studio);
  if (drawing !== null) return { ...drawing, kind: "refused" };
  const steps: readonly (() => Promise<RefusedPlace | null>)[] = [
    () => settleOpenTries(transaction, input, activeTries),
    () => writeAnchorMark(transaction, input, fresh, anchor),
    () => binAllDriveCopies(transaction, input, activeTries, removed),
    () =>
      removeAllReactions(
        transaction,
        wiring.privateFolder,
        activeTries,
        removed,
      ),
    () => removeAllStudioRuns(transaction, studio, activeTries, removed, left),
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
  for (const step of steps) {
    const failedPlace = await step();
    if (failedPlace === null) continue;
    collectRemainingLeft(activeTries, doneRuns, left);
    return { kind: "stopped", report: reportWith(failedPlace) };
  }
  return { kind: "done", report: reportWith(null) };
}
