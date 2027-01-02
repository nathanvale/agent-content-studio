import type { RecordedEffect } from "agent-cli-kernel";
import { ArtifactKey } from "../artifact/rules.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import {
  isCataloguePathMissing,
  leftRunRecordOf,
  removePartialPathsFor,
  removeCataloguePath,
} from "../catalogue/remove.ts";
import {
  isReactionPathsMissing,
  removeReactionPaths,
} from "../reaction/remove.ts";
import type { KeepPort } from "../shared/ports.ts";
import { changeRunWithSpendingLock } from "../spending/change.ts";
import type { RunStudios } from "./meme-remove-checks.ts";
import { keepHashForRemove } from "./meme-remove-copies.ts";
import type { ActiveTryPlan } from "./meme-remove-runs.ts";
import { stateCandidatesFor } from "./meme-remove-runs.ts";
import {
  recordRemoveStep,
  type RemoveEffect,
  type RemoveTransaction,
} from "./meme-remove-step.ts";
import {
  driveBinEndDay,
  handedInPlaceOf,
  type LeftPlaceItem,
  type RefusedPlace,
  type RemovePlaceItem,
} from "./meme-remove-text.ts";
import type { Wiring } from "./wiring.ts";

export async function binAllDriveCopies(
  transaction: RemoveTransaction,
  input: {
    readonly wiring: Wiring;
    readonly keep: KeepPort | null;
    readonly keepEffect: { current: RecordedEffect<RemoveEffect> | undefined };
    readonly targetRaw: string;
  },
  activeTries: readonly ActiveTryPlan[],
  removed: RemovePlaceItem[],
  left: LeftPlaceItem[],
): Promise<RefusedPlace | null> {
  for (const { run, driveCopy } of activeTries)
    if (driveCopy !== null && driveCopy.sharedWith !== null)
      left.push({
        place: "drive",
        run: run.text,
        path: driveCopy.contentHash,
        detail: `Drive copy for ${run.text}, which ${driveCopy.sharedWith} also uses`,
      });
  const withDrive = activeTries.filter(
    (entry) => keepHashForRemove(entry.driveCopy) !== null,
  );
  if (withDrive.length === 0) {
    await transaction.notNeeded({
      effect: "remove.3-keep",
      reason: "No try in scope has a Drive copy of its own.",
    });
    return null;
  }
  const keep = input.keep;
  if (keep === null) {
    return {
      place: "drive",
      run: withDrive[0]?.run.text ?? input.targetRaw,
      cause: "The Keep Port is not available for Drive copies",
      repair:
        "Check the Keep Port setup, then run the same meme remove command again.",
    };
  }
  return recordRemoveStep(transaction, {
    effect: "remove.3-keep",
    place: "drive",
    run: input.targetRaw,
    work: async (recorded) => {
      input.keepEffect.current = recorded;
      try {
        for (const entry of withDrive) {
          const copy = entry.driveCopy;
          if (copy === null) continue;
          const answer = await keep.bin({
            contentHash: copy.contentHash,
            ...(copy.place === undefined ? {} : { place: copy.place }),
            ...(copy.keepFolder === undefined
              ? {}
              : { keepFolder: copy.keepFolder }),
          });
          switch (answer.kind) {
            case "moved": {
              const purgeDate = driveBinEndDay(
                input.wiring.clock.now(),
                input.wiring.clock.timeZone,
              );
              removed.push({
                place: "drive",
                run: entry.run.text,
                drivePlace: answer.place,
                binPurgeDate: purgeDate,
                detail: `Drive copy for ${entry.run.text} moved to Drive's bin (Drive deletes the bin for good after 30 days, around ${purgeDate})`,
              });
              break;
            }
            case "in-bin":
              removed.push({
                place: "drive",
                run: entry.run.text,
                drivePlace: answer.place,
                detail: `Drive copy for ${entry.run.text} was already in Drive's bin (Drive deletes the bin for good after 30 days)`,
              });
              break;
            case "missing":
              removed.push({
                place: "drive",
                run: entry.run.text,
                detail: `Drive copy for ${entry.run.text} was already absent from Drive`,
              });
              break;
            case "refused":
              return {
                place: "drive",
                run: entry.run.text,
                cause: answer.cause,
                repair: answer.repair,
              };
            default: {
              const unhandled: never = answer;
              return unhandled;
            }
          }
        }
        return null;
      } finally {
        input.keepEffect.current = undefined;
      }
    },
    notConfirmed: () => undefined,
  });
}

export async function removeAllReactions(
  transaction: RemoveTransaction,
  privateFolder: string | null,
  activeTries: readonly ActiveTryPlan[],
  removed: RemovePlaceItem[],
): Promise<RefusedPlace | null> {
  if (privateFolder === null) {
    await transaction.notNeeded({
      effect: "remove.4-reactions",
      reason: "No private folder is configured.",
    });
    return null;
  }
  const keyed = activeTries.map(({ run }) => ({
    run: run.text,
    key: ArtifactKey.forRun(run),
  }));
  return recordRemoveStep(transaction, {
    effect: "remove.4-reactions",
    place: "reactions",
    run: keyed[0]?.run ?? "",
    work: () => {
      for (const { run, key } of keyed) {
        const answer = removeReactionPaths(privateFolder, key);
        if (!answer.ok)
          return Promise.resolve({
            place: "reactions",
            run,
            path: answer.path,
            cause: answer.cause,
            repair: answer.repair,
          });
        for (const path of answer.paths)
          removed.push({
            place: "reactions",
            run,
            path,
            detail: `Reaction note ${path}`,
          });
      }
      return Promise.resolve(null);
    },
    notConfirmed: () => {
      const still = keyed.find(
        ({ key }) => !isReactionPathsMissing(privateFolder, key),
      );
      return still === undefined
        ? undefined
        : `A Reaction note for ${still.run} is still in ${privateFolder}`;
    },
  });
}

export async function removeAllStudioRuns(
  transaction: RemoveTransaction,
  studios: RunStudios,
  activeTries: readonly ActiveTryPlan[],
  removed: RemovePlaceItem[],
  left: LeftPlaceItem[],
): Promise<RefusedPlace | null> {
  const clearedNoLeft: ActiveTryPlan[] = [];
  return recordRemoveStep(transaction, {
    effect: "remove.5-studio",
    place: "image-studio",
    run: activeTries[0]?.run.text ?? "",
    work: async () => {
      for (const entry of activeTries) {
        const studio = studios.get(entry.run.text);
        if (studio === undefined)
          return {
            place: "image-studio",
            run: entry.run.text,
            cause: `Run ${entry.run.text} has no matching image Studio`,
            repair: "Run the same meme remove command again.",
          };
        const answer = await studio.remove(entry.run);
        switch (answer.kind) {
          case "cleared":
            removed.push({
              place: "image-studio",
              run: entry.run.text,
              detail: `Image Studio Run folder for ${entry.run.text}`,
            });
            for (const unknownPath of answer.left) {
              left.push({
                place: "image-studio",
                run: entry.run.text,
                path: unknownPath,
                detail: `Unknown file left in the image Studio's folder for ${entry.run.text}`,
              });
            }
            if (answer.left.length === 0) clearedNoLeft.push(entry);
            break;
          case "missing":
            break;
          case "left":
            left.push(handedInPlaceOf(entry.run.text, answer.path));
            break;
          case "busy":
            return {
              place: "image-studio",
              run: entry.run.text,
              cause: answer.cause,
              repair: answer.repair,
            };
          case "refused":
            return {
              place: "image-studio",
              run: entry.run.text,
              path: answer.path,
              cause: answer.cause,
              repair: answer.repair,
            };
          default: {
            const unhandled: never = answer;
            return unhandled;
          }
        }
      }
      return null;
    },
    notConfirmed: async () => {
      for (const { run } of clearedNoLeft) {
        const studio = studios.get(run.text);
        if (studio === undefined || studio.capabilities.kind !== "draw")
          continue;
        const looked = await studio.look(run);
        if (looked.kind !== "not-sent")
          return `The image Studio still answers ${looked.kind} for ${run.text}`;
      }
      return undefined;
    },
  });
}

type CatalogueTarget = { readonly run: string; readonly path: string };

function removeCatalogueTargets(
  transaction: RemoveTransaction,
  catalogue: Catalogue,
  targets: readonly CatalogueTarget[],
  removed: RemovePlaceItem[],
  what: {
    readonly effect: "remove.6-state" | "remove.7-artifact";
    readonly place: string;
    readonly label: string;
  },
): Promise<RefusedPlace | null> {
  const { effect, place, label } = what;
  return recordRemoveStep(transaction, {
    effect,
    place,
    run: targets[0]?.run ?? "",
    work: () => {
      for (const { run, path } of targets) {
        const answer = removeCataloguePath(catalogue.root, path);
        if (!answer.ok)
          return Promise.resolve({
            place,
            run,
            path: answer.path,
            cause: answer.cause,
            repair: answer.repair,
          });
        for (const gone of answer.paths)
          removed.push({ place, run, path: gone, detail: `${label} ${gone}` });
      }
      return Promise.resolve(null);
    },
    notConfirmed: () => {
      const still = targets.find(
        ({ path }) => !isCataloguePathMissing(catalogue.root, path),
      );
      return still === undefined
        ? undefined
        : `${label} ${still.path} is still there`;
    },
  });
}

export function removeAllStatePaths(
  transaction: RemoveTransaction,
  catalogue: Catalogue,
  activeTries: readonly ActiveTryPlan[],
  removed: RemovePlaceItem[],
): Promise<RefusedPlace | null> {
  const targets = activeTries.flatMap((entry) =>
    stateCandidatesFor(
      catalogue,
      ArtifactKey.forRun(entry.run),
      entry.artifact?.provenance.references.length ?? 0,
      keepHashForRemove(entry.driveCopy),
    ).map((path) => ({ run: entry.run.text, path })),
  );
  return removeCatalogueTargets(transaction, catalogue, targets, removed, {
    effect: "remove.6-state",
    place: "user-state",
    label: "User state file",
  });
}

export function removeAllArtifactRecords(
  transaction: RemoveTransaction,
  catalogue: Catalogue,
  activeTries: readonly ActiveTryPlan[],
  removed: RemovePlaceItem[],
): Promise<RefusedPlace | null> {
  const targets = activeTries.map((entry) => ({
    run: entry.run.text,
    path: catalogue.artifactPath(ArtifactKey.forRun(entry.run)),
  }));
  return removeCatalogueTargets(transaction, catalogue, targets, removed, {
    effect: "remove.7-artifact",
    place: "artifact-record",
    label: "Artifact record",
  });
}

export async function writeLeftRunRecords(
  transaction: RemoveTransaction,
  input: {
    readonly wiring: Wiring;
    readonly catalogue: Catalogue;
    readonly signal: AbortSignal;
  },
  orderedTries: readonly ActiveTryPlan[],
  removed: RemovePlaceItem[],
  left: LeftPlaceItem[],
  doneRuns: Set<string>,
): Promise<RefusedPlace | null> {
  const { catalogue } = input;
  return recordRemoveStep(transaction, {
    effect: "remove.8-run",
    place: "run-record",
    run: orderedTries[0]?.run.text ?? "",
    work: async () => {
      for (const { run, runPath } of orderedTries) {
        const refused = (path: string, cause: string, repair: string) => ({
          place: "run-record",
          run: run.text,
          path,
          cause,
          repair,
        });
        const partials = removePartialPathsFor(catalogue.root, runPath);
        if (!partials.ok)
          return refused(partials.path, partials.cause, partials.repair);
        for (const path of partials.paths)
          removed.push({
            place: "run-record",
            run: run.text,
            path,
            detail: `Part-written Run record ${path}`,
          });
        const written = await changeRunWithSpendingLock({
          catalogue,
          clock: input.wiring.clock,
          signal: input.signal,
          run,
          change: (latest) =>
            latest.kind === "active" ? leftRunRecordOf(latest) : latest,
        });
        if (!written.ok)
          return refused(
            runPath,
            written.message,
            "Run the same meme remove command again.",
          );
        doneRuns.add(run.text);
        left.push({
          place: "run-record",
          run: run.text,
          path: runPath,
          detail: `Shrunk Run record for ${run.text}`,
        });
      }
      return null;
    },
    notConfirmed: () => {
      const still = orderedTries.find(({ run }) => {
        const back = catalogue.run(run);
        return back.kind !== "found" || back.value.kind !== "left";
      });
      return still === undefined
        ? undefined
        : `Run record ${still.runPath} did not shrink`;
    },
  });
}
