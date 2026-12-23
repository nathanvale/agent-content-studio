import { RunKey } from "../artifact/rules.ts";
import { parseImageRunStudio } from "../concept/rules.ts";
import type { ImageRunStudio } from "../concept/rules.ts";
import { fieldOf, unknownFieldOf } from "../settings/rules.ts";
import { textOf } from "./store.ts";

export type RunRecord = {
  readonly run: RunKey;
  readonly requestSha256: string;
  readonly askedBy: string;
  readonly imageStudio: ImageRunStudio;
};

const runFields = ["run", "requestSha256", "askedBy", "imageStudio"];

export function parseRun(raw: unknown): RunRecord | undefined {
  const run = RunKey.parse(textOf(raw, "run") ?? "");
  const requestSha256 = textOf(raw, "requestSha256");
  const askedBy = textOf(raw, "askedBy");
  const imageStudio = parseImageRunStudio(fieldOf(raw, "imageStudio"));
  return run.ok &&
    requestSha256 &&
    askedBy &&
    imageStudio !== undefined &&
    unknownFieldOf(raw, runFields) === undefined
    ? { run: run.value, requestSha256, askedBy, imageStudio }
    : undefined;
}

export function runJson(record: RunRecord): unknown {
  return {
    run: record.run.text,
    requestSha256: record.requestSha256,
    askedBy: record.askedBy,
    imageStudio: record.imageStudio,
  };
}
