import { RunKey } from "../artifact/rules.ts";
import { parseImageRunStudio } from "../concept/rules.ts";
import type { ImageRunStudio } from "../concept/rules.ts";
import { fieldOf, unknownFieldOf } from "../pack/rules.ts";
import { parseRunSpending, runSpendingJson } from "../spending/rules.ts";
import type { RunSpending } from "../spending/rules.ts";
import { textOf } from "./store.ts";

export type RunRecord = {
  readonly run: RunKey;
  readonly requestSha256: string;
  readonly askedBy: string;
  readonly imageStudio: ImageRunStudio;
  readonly spending?: RunSpending;
};

const runFields = [
  "run",
  "requestSha256",
  "askedBy",
  "imageStudio",
  "spending",
];

export function parseRun(raw: unknown): RunRecord | undefined {
  const run = RunKey.parse(textOf(raw, "run") ?? "");
  const requestSha256 = textOf(raw, "requestSha256");
  const askedBy = textOf(raw, "askedBy");
  const imageStudio = parseImageRunStudio(fieldOf(raw, "imageStudio"));
  const rawSpending = fieldOf(raw, "spending");
  const spending =
    rawSpending === undefined ? undefined : parseRunSpending(rawSpending);
  if (rawSpending !== undefined && spending === undefined) return undefined;
  return run.ok &&
    requestSha256 &&
    askedBy &&
    imageStudio !== undefined &&
    unknownFieldOf(raw, runFields) === undefined
    ? {
        run: run.value,
        requestSha256,
        askedBy,
        imageStudio,
        ...(spending === undefined ? {} : { spending }),
      }
    : undefined;
}

export function runJson(record: RunRecord): unknown {
  return {
    run: record.run.text,
    requestSha256: record.requestSha256,
    askedBy: record.askedBy,
    imageStudio: record.imageStudio,
    ...(record.spending === undefined
      ? {}
      : { spending: runSpendingJson(record.spending) }),
  };
}
