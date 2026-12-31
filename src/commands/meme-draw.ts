import type { ImageRequest } from "../concept/rules.ts";
import type { ImageStudioPort } from "../shared/ports.ts";
import { centsToCost } from "../spending/cost.ts";
import type { SpendingDraw } from "./draw-spending.ts";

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

export function memeDraw(
  studio: ImageStudioPort,
  request: ImageRequest,
): SpendingDraw {
  return {
    run: request.run,
    cost:
      studio.capabilities.kind === "draw"
        ? centsToCost(studio.capabilities.estimateUsCents[request.size])
        : null,
    look: (run) => studio.look(run),
  };
}
