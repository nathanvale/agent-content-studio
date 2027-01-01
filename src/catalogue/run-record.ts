import { RunKey } from "../artifact/rules.ts";
import { parseImageRunStudio } from "../concept/rules.ts";
import type { ImageRunStudio } from "../concept/rules.ts";
import { fieldOf, sha256TextOf, unknownFieldOf } from "../pack/rules.ts";
import {
  leftRunSpendingJson,
  parseLeftRunSpending,
} from "../spending/left/rules.ts";
import type { LeftRunSpending } from "../spending/left/rules.ts";
import { parseRunSpending, runSpendingJson } from "../spending/rules.ts";
import type { RunSpending } from "../spending/rules.ts";
import { infographicRunJson, parseInfographicRun } from "./infographic-run.ts";
import type { InfographicRunRecord } from "./infographic-run.ts";
import { textOf } from "./store.ts";

type UnfinishedCopy = {
  readonly run: RunKey;
  readonly contentHash: string | null;
};

export type MemeRemovePlan = {
  readonly yes: string;
  readonly runs: readonly RunKey[];
  readonly target: RunKey;
  readonly onlyThisTry: boolean;
  readonly unfinishedCopies: readonly UnfinishedCopy[];
  readonly privateFolder: string | null;
};

export type ActiveRunRecord = {
  readonly kind: "active";
  readonly run: RunKey;
  readonly requestSha256: string;
  readonly askedBy: string;
  readonly imageStudio: ImageRunStudio;
  readonly spending?: RunSpending;
  readonly removeMark?: MemeRemovePlan;
};

export type LeftRunRecord = {
  readonly kind: "left";
  readonly run: RunKey;
  readonly askedBy: string;
  readonly spending?: LeftRunSpending;
};

export type RunRecord = ActiveRunRecord | LeftRunRecord | InfographicRunRecord;

const activeRunFields = [
  "run",
  "requestSha256",
  "askedBy",
  "imageStudio",
  "spending",
  "removing",
];

const leftRunFields = ["run", "deleted", "askedBy", "spending"];
const removeMarkFields = [
  "yes",
  "runs",
  "target",
  "onlyThisTry",
  "unfinishedCopies",
  "privateFolder",
];

function parseRunKeys(raw: unknown): readonly RunKey[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const runs: RunKey[] = [];
  for (const item of raw) {
    const parsed = RunKey.parse(typeof item === "string" ? item : "");
    if (!parsed.ok) return undefined;
    runs.push(parsed.value);
  }
  return runs;
}

function parseUnfinishedCopies(
  raw: unknown,
): readonly UnfinishedCopy[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const copies: UnfinishedCopy[] = [];
  for (const item of raw) {
    const run = RunKey.parse(textOf(item, "run") ?? "");
    const rawHash = fieldOf(item, "contentHash");
    const contentHash = rawHash === null ? null : sha256TextOf(rawHash);
    if (
      !run.ok ||
      contentHash === undefined ||
      unknownFieldOf(item, ["run", "contentHash"]) !== undefined
    )
      return undefined;
    copies.push({ run: run.value, contentHash });
  }
  return copies;
}

function scopeFits(
  runs: readonly RunKey[],
  target: RunKey,
  onlyThisTry: boolean,
): boolean {
  return (
    runs.some((run) => run.text === target.text) &&
    (!onlyThisTry || runs.length === 1)
  );
}

function parseRemoveMark(raw: unknown): MemeRemovePlan | undefined {
  if (unknownFieldOf(raw, removeMarkFields) !== undefined) return undefined;
  const yes = sha256TextOf(fieldOf(raw, "yes"));
  const runs = parseRunKeys(fieldOf(raw, "runs"));
  const target = RunKey.parse(textOf(raw, "target") ?? "");
  const onlyThisTry = fieldOf(raw, "onlyThisTry");
  const unfinishedCopies = parseUnfinishedCopies(
    fieldOf(raw, "unfinishedCopies"),
  );
  const privateFolder = fieldOf(raw, "privateFolder");
  return yes === undefined ||
    (privateFolder !== null && typeof privateFolder !== "string") ||
    runs === undefined ||
    runs.length === 0 ||
    unfinishedCopies === undefined ||
    !target.ok ||
    typeof onlyThisTry !== "boolean" ||
    !scopeFits(runs, target.value, onlyThisTry)
    ? undefined
    : {
        yes,
        runs,
        target: target.value,
        onlyThisTry,
        unfinishedCopies,
        privateFolder,
      };
}

function parseLeftRun(raw: unknown): LeftRunRecord | undefined {
  if (
    fieldOf(raw, "deleted") !== true ||
    unknownFieldOf(raw, leftRunFields) !== undefined
  )
    return undefined;
  const run = RunKey.parse(textOf(raw, "run") ?? "");
  const askedBy = textOf(raw, "askedBy");
  const rawSpending = fieldOf(raw, "spending");
  const spending =
    rawSpending === undefined ? undefined : parseLeftRunSpending(rawSpending);
  if (rawSpending !== undefined && spending === undefined) return undefined;
  return run.ok && askedBy
    ? {
        kind: "left",
        run: run.value,
        askedBy,
        ...(spending === undefined ? {} : { spending }),
      }
    : undefined;
}

export function parseRun(raw: unknown): RunRecord | undefined {
  if (fieldOf(raw, "deleted") !== undefined) return parseLeftRun(raw);
  if (fieldOf(raw, "infographic") !== undefined)
    return parseInfographicRun(raw);
  const run = RunKey.parse(textOf(raw, "run") ?? "");
  const requestSha256 = textOf(raw, "requestSha256");
  const askedBy = textOf(raw, "askedBy");
  const imageStudio = parseImageRunStudio(fieldOf(raw, "imageStudio"));
  const rawSpending = fieldOf(raw, "spending");
  const spending =
    rawSpending === undefined ? undefined : parseRunSpending(rawSpending);
  if (rawSpending !== undefined && spending === undefined) return undefined;
  const rawRemoving = fieldOf(raw, "removing");
  const removeMark =
    rawRemoving === undefined ? undefined : parseRemoveMark(rawRemoving);
  if (rawRemoving !== undefined && removeMark === undefined) return undefined;
  return run.ok &&
    requestSha256 &&
    askedBy &&
    imageStudio !== undefined &&
    unknownFieldOf(raw, activeRunFields) === undefined
    ? {
        kind: "active",
        run: run.value,
        requestSha256,
        askedBy,
        imageStudio,
        ...(spending === undefined ? {} : { spending }),
        ...(removeMark === undefined ? {} : { removeMark }),
      }
    : undefined;
}

export function runJson(record: RunRecord): unknown {
  if (record.kind === "infographic") return infographicRunJson(record);
  if (record.kind === "left") {
    return {
      run: record.run.text,
      deleted: true,
      askedBy: record.askedBy,
      ...(record.spending === undefined
        ? {}
        : { spending: leftRunSpendingJson(record.spending) }),
    };
  }
  return {
    run: record.run.text,
    requestSha256: record.requestSha256,
    askedBy: record.askedBy,
    imageStudio: record.imageStudio,
    ...(record.spending === undefined
      ? {}
      : { spending: runSpendingJson(record.spending) }),
    ...(record.removeMark === undefined
      ? {}
      : {
          removing: {
            yes: record.removeMark.yes,
            runs: record.removeMark.runs.map((entry) => entry.text),
            target: record.removeMark.target.text,
            onlyThisTry: record.removeMark.onlyThisTry,
            privateFolder: record.removeMark.privateFolder,
            unfinishedCopies: record.removeMark.unfinishedCopies.map(
              ({ run, contentHash }) => ({ run: run.text, contentHash }),
            ),
          },
        }),
  };
}
