import { RunKey } from "../artifact/rules.ts";
import { keyMessageFrom } from "../infographic/rules.ts";
import { fieldOf, sha256TextOf, unknownFieldOf } from "../pack/rules.ts";
import { parseRunSpending, runSpendingJson } from "../spending/rules.ts";
import type { RunSpending } from "../spending/rules.ts";
import { textOf } from "./store.ts";

export type InfographicRunRecord = {
  readonly kind: "infographic";
  readonly run: RunKey;
  readonly requestSha256: string;
  readonly askedBy: string;
  readonly studio: string;
  readonly keyMessage: string;
  readonly source: {
    readonly name: string;
    readonly path: string;
    readonly sha256: string;
  };
  readonly spending?: RunSpending;
};

const runFields = [
  "run",
  "requestSha256",
  "askedBy",
  "infographic",
  "spending",
];
const infographicFields = ["studio", "keyMessage", "source"];
const sourceFields = ["name", "path", "sha256"];

function parseSource(raw: unknown): InfographicRunRecord["source"] | undefined {
  const name = textOf(raw, "name");
  const path = textOf(raw, "path");
  const sha256 = sha256TextOf(fieldOf(raw, "sha256"));
  return name &&
    path &&
    sha256 !== undefined &&
    unknownFieldOf(raw, sourceFields) === undefined
    ? { name, path, sha256 }
    : undefined;
}

export function parseInfographicRun(
  raw: unknown,
): InfographicRunRecord | undefined {
  const own = fieldOf(raw, "infographic");
  const run = RunKey.parse(textOf(raw, "run") ?? "");
  const requestSha256 = sha256TextOf(fieldOf(raw, "requestSha256"));
  const askedBy = textOf(raw, "askedBy");
  const studio = textOf(own, "studio");
  const keyMessage = keyMessageFrom(fieldOf(own, "keyMessage"));
  const source = parseSource(fieldOf(own, "source"));
  const rawSpending = fieldOf(raw, "spending");
  const spending =
    rawSpending === undefined ? undefined : parseRunSpending(rawSpending);
  if (rawSpending !== undefined && spending === undefined) return undefined;
  return run.ok &&
    requestSha256 !== undefined &&
    askedBy &&
    studio &&
    keyMessage !== undefined &&
    source !== undefined &&
    unknownFieldOf(own, infographicFields) === undefined &&
    unknownFieldOf(raw, runFields) === undefined
    ? {
        kind: "infographic",
        run: run.value,
        requestSha256,
        askedBy,
        studio,
        keyMessage,
        source,
        ...(spending === undefined ? {} : { spending }),
      }
    : undefined;
}

export function infographicRunJson(record: InfographicRunRecord): unknown {
  const { run, requestSha256, askedBy, studio, keyMessage, source, spending } =
    record;
  return {
    run: run.text,
    requestSha256,
    askedBy,
    infographic: { studio, keyMessage, source },
    ...(spending === undefined ? {} : { spending: runSpendingJson(spending) }),
  };
}
