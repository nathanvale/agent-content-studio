import type { DrawProblem } from "../shared/ports.ts";
import { messageText } from "./change-ending.ts";

export function drawProblemNotice(
  problem: DrawProblem | null | undefined,
): string {
  if (problem === null || problem === undefined) return "";
  return ` This picture cannot be drawn yet. ${messageText(problem.cause)}. ${messageText(problem.repair)}.`;
}

export function drawProblemField(
  problem: DrawProblem | null | undefined,
): { readonly drawProblem: DrawProblem } | Record<never, never> {
  return problem === null || problem === undefined
    ? {}
    : { drawProblem: problem };
}
