import type { RunKey } from "../artifact/rules.ts";
import type { ImageRequest } from "../concept/rules.ts";
import type { ImageStudioPort } from "../shared/ports.ts";
import { centsToCost } from "../spending/cost.ts";
import type { SpendingDraw } from "./draw-spending.ts";
import type { LookAtRun } from "./spending-look.ts";

type MemeEffect =
  | "meme.begin"
  | "spending.reserve"
  | "image.ask"
  | "spending.settle"
  | "record.preview";

export type MemeChange = {
  record<T>(
    effect: MemeEffect,
    operation: () => Promise<T>,
    readBack: (result: T) => Promise<boolean>,
  ): Promise<T>;
  notNeeded(input: {
    readonly effect: Exclude<MemeEffect, "meme.begin">;
    readonly reason: string;
  }): Promise<void>;
};

export function memeDrawWithCost(
  studio: ImageStudioPort,
  run: RunKey,
  usCents: number | null,
): SpendingDraw {
  const look: LookAtRun = (asked) => studio.look(asked);
  return {
    run,
    cost: usCents === null ? null : centsToCost(usCents),
    look,
    studios:
      studio.capabilities.kind === "draw"
        ? [{ name: studio.capabilities.studio, look }]
        : [],
  };
}

export function memeDraw(
  studio: ImageStudioPort,
  request: ImageRequest,
): SpendingDraw {
  return memeDrawWithCost(
    studio,
    request.run,
    studio.capabilities.kind === "draw"
      ? studio.capabilities.estimateUsCents[request.size]
      : null,
  );
}
