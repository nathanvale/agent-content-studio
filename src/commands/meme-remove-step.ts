import type { RecordedEffect } from "agent-cli-kernel";
import { causeFrom } from "./change-ending.ts";
import type { RefusedPlace } from "./meme-remove-text.ts";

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

const rerun = "Run the same meme remove command again.";

export async function recordRemoveStep(
  transaction: RemoveTransaction,
  step: {
    readonly effect: RemoveEffect;
    readonly place: string;
    readonly run: string;
    readonly work: (
      recorded: RecordedEffect<RemoveEffect>,
    ) => Promise<RefusedPlace | null>;
    readonly notConfirmed: () =>
      | string
      | undefined
      | Promise<string | undefined>;
  },
): Promise<RefusedPlace | null> {
  const { effect, place, run } = step;
  let refused: RefusedPlace | null = {
    place,
    run,
    cause: "This step could not be read back",
    repair: rerun,
  };
  try {
    await transaction.record(effect, step.work, async (answer) => {
      if (answer !== null) {
        refused = answer;
        return false;
      }
      const cause = await step.notConfirmed();
      refused =
        cause === undefined ? null : { place, run, cause, repair: rerun };
      return refused === null;
    });
  } catch (error) {
    return { place, run, cause: causeFrom(error).reason, repair: rerun };
  }
  return refused;
}
