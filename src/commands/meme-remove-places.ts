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
import type { ImageStudioPort, KeepPort } from "../shared/ports.ts";
import { writeRunWithSpendingLock } from "../spending/change.ts";
import type { ActiveTryPlan } from "./meme-remove-runs.ts";
import { stateCandidatesFor } from "./meme-remove-runs.ts";
import {
  driveBinEndDay,
  type LeftPlaceItem,
  type RefusedPlace,
  type RemovePlaceItem,
} from "./meme-remove-text.ts";
import type { Wiring } from "./wiring.ts";

export const removeEffects = [
  "remove.1-settle",
  "remove.2-mark",
  "remove.3-keep",
  "remove.4-reactions",
  "remove.5-studio",
  "remove.6-state",
  "remove.7-artifact",
  "remove.8-run",
] as const;

export type RemoveEffect = (typeof removeEffects)[number];

export type RemoveTransaction = {
  record<T>(
    effect: RemoveEffect,
    operation: (recorded: RecordedEffect<RemoveEffect>) => Promise<T>,
    readBack: (result: T) => Promise<boolean>,
  ): Promise<T>;
  notNeeded(input: {
    readonly effect: RemoveEffect;
    readonly reason: string;
  }): Promise<void>;
};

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
): Promise<RefusedPlace | null> {
  const withDrive = activeTries.filter((entry) => entry.driveCopy !== null);
  if (withDrive.length === 0) {
    await transaction.notNeeded({
      effect: "remove.3-keep",
      reason: "No try in scope has a Drive copy.",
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
  let failed: RefusedPlace | null = null;
  await transaction.record(
    "remove.3-keep",
    async (recorded) => {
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
              failed = {
                place: "drive",
                run: entry.run.text,
                cause: answer.cause,
                repair: answer.repair,
              };
              return { ok: false as const };
            default: {
              const unhandled: never = answer;
              return unhandled;
            }
          }
        }
        return { ok: true as const };
      } finally {
        input.keepEffect.current = undefined;
      }
    },
    (result) => Promise.resolve(result.ok),
  );
  return failed;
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
  let failed: RefusedPlace | null = null;
  await transaction.record<{ readonly ok: boolean }>(
    "remove.4-reactions",
    () => {
      for (const entry of activeTries) {
        const res = removeReactionPaths(
          privateFolder,
          ArtifactKey.forRun(entry.run),
        );
        if (!res.ok) {
          failed = {
            place: "reactions",
            run: entry.run.text,
            path: res.path,
            cause: res.cause,
            repair: res.repair,
          };
          return Promise.resolve({ ok: false as const });
        }
        for (const path of res.paths) {
          removed.push({
            place: "reactions",
            run: entry.run.text,
            path,
            detail: `Reaction note ${path}`,
          });
        }
      }
      return Promise.resolve({ ok: true as const });
    },
    (result) =>
      Promise.resolve(
        result.ok &&
          activeTries.every((entry) =>
            isReactionPathsMissing(
              privateFolder,
              ArtifactKey.forRun(entry.run),
            ),
          ),
      ),
  );
  return failed;
}

export async function removeAllStudioRuns(
  transaction: RemoveTransaction,
  studio: ImageStudioPort,
  activeTries: readonly ActiveTryPlan[],
  removed: RemovePlaceItem[],
  left: LeftPlaceItem[],
): Promise<RefusedPlace | null> {
  let failed: RefusedPlace | null = null;
  const clearedNoLeft: ActiveTryPlan[] = [];
  await transaction.record(
    "remove.5-studio",
    async () => {
      for (const entry of activeTries) {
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
                detail: `Unknown file left in image Studio Run folder for ${entry.run.text}`,
              });
            }
            if (answer.left.length === 0) clearedNoLeft.push(entry);
            break;
          case "missing":
            break;
          case "left":
            left.push({
              place: "hand-in",
              run: entry.run.text,
              path: answer.path,
              detail: `Handed-in picture for ${entry.run.text} left where you put it`,
            });
            break;
          case "busy":
            failed = {
              place: "image-studio",
              run: entry.run.text,
              cause: answer.cause,
              repair: answer.repair,
            };
            return { ok: false as const };
          case "refused":
            failed = {
              place: "image-studio",
              run: entry.run.text,
              path: answer.path,
              cause: answer.cause,
              repair: answer.repair,
            };
            return { ok: false as const };
          default: {
            const unhandled: never = answer;
            return unhandled;
          }
        }
      }
      return { ok: true as const };
    },
    async (result) => {
      if (!result.ok) return false;
      if (studio.capabilities.kind !== "draw") return true;
      for (const entry of clearedNoLeft) {
        const looked = await studio.look(entry.run);
        if (looked.kind !== "not-sent") return false;
      }
      return true;
    },
  );
  return failed;
}

type CatalogueTarget = { readonly run: string; readonly path: string };

async function removeCatalogueTargets(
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
  let failed: RefusedPlace | null = null;
  await transaction.record<{ readonly ok: boolean }>(
    what.effect,
    () => {
      for (const target of targets) {
        const answer = removeCataloguePath(catalogue.root, target.path);
        if (!answer.ok) {
          failed = {
            place: what.place,
            run: target.run,
            path: answer.path,
            cause: answer.cause,
            repair: answer.repair,
          };
          return Promise.resolve({ ok: false as const });
        }
        for (const path of answer.paths) {
          removed.push({
            place: what.place,
            run: target.run,
            path,
            detail: `${what.label} ${path}`,
          });
        }
      }
      return Promise.resolve({ ok: true as const });
    },
    (result) =>
      Promise.resolve(
        result.ok &&
          targets.every((target) =>
            isCataloguePathMissing(catalogue.root, target.path),
          ),
      ),
  );
  return failed;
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
      entry.driveCopy?.contentHash ?? null,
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
  let failed: RefusedPlace | null = null;
  await transaction.record(
    "remove.8-run",
    async () => {
      for (const entry of orderedTries) {
        const latest = input.catalogue.run(entry.run);
        if (latest.kind !== "found") {
          failed = {
            place: "run-record",
            run: entry.run.text,
            path: entry.runPath,
            cause: `Run record ${entry.runPath} could not be read before shrinking`,
            repair: "Run the same meme remove command again.",
          };
          return { ok: false as const };
        }
        if (latest.value.kind === "active") {
          const partials = removePartialPathsFor(
            input.catalogue.root,
            entry.runPath,
          );
          if (!partials.ok) {
            failed = {
              place: "run-record",
              run: entry.run.text,
              path: partials.path,
              cause: partials.cause,
              repair: partials.repair,
            };
            return { ok: false as const };
          }
          for (const path of partials.paths)
            removed.push({
              place: "run-record",
              run: entry.run.text,
              path,
              detail: `Part-written Run record ${path}`,
            });
          const shrunk = leftRunRecordOf(latest.value);
          const written = await writeRunWithSpendingLock({
            catalogue: input.catalogue,
            clock: input.wiring.clock,
            signal: input.signal,
            record: shrunk,
          });
          if (!written.ok) {
            failed = {
              place: "run-record",
              run: entry.run.text,
              path: entry.runPath,
              cause: written.message,
              repair: "Run the same meme remove command again.",
            };
            return { ok: false as const };
          }
        }
        doneRuns.add(entry.run.text);
        removed.push({
          place: "run-record",
          run: entry.run.text,
          path: entry.runPath,
          detail: `Run record for ${entry.run.text} shrunk to removal marker`,
        });
        left.push({
          place: "run-record",
          run: entry.run.text,
          path: entry.runPath,
          detail: `Shrunk Run record for ${entry.run.text}`,
        });
      }
      return { ok: true as const };
    },
    (result) =>
      Promise.resolve(
        result.ok &&
          orderedTries.every((entry) => {
            const back = input.catalogue.run(entry.run);
            return back.kind === "found" && back.value.kind === "left";
          }),
      ),
  );
  return failed;
}
