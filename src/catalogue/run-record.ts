import { RunKey } from "../artifact/rules.ts";
import { textOf } from "./store.ts";

export type RunRecord = {
  readonly run: RunKey;
  readonly requestSha256: string;
  readonly askedBy: string;
};

export function parseRun(raw: unknown): RunRecord | undefined {
  const run = RunKey.parse(textOf(raw, "run") ?? "");
  const requestSha256 = textOf(raw, "requestSha256");
  const askedBy = textOf(raw, "askedBy");
  return run.ok && requestSha256 && askedBy
    ? { run: run.value, requestSha256, askedBy }
    : undefined;
}

export function runJson(record: RunRecord): unknown {
  return {
    run: record.run.text,
    requestSha256: record.requestSha256,
    askedBy: record.askedBy,
  };
}
