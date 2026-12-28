import { sha256Of } from "./rules.ts";
import type { KeepCheckPath } from "./rules.ts";

type KeepCheckState =
  | "valid"
  | "missing"
  | "changed"
  | "in-bin"
  | "not-checked";

export type KeepCheckRow = {
  readonly artifact: string | null;
  readonly state: KeepCheckState;
  readonly paths: readonly KeepCheckPath[];
  readonly place: string | null;
  readonly savedPlace: string | null;
  readonly contentHash: string | null;
  readonly cause: string | null;
  readonly repair: string | null;
};

export type KeepRecordEntry = {
  readonly artifact: string;
  readonly place: string;
  readonly contentHash: string;
};

type KeepRecordPlan = {
  readonly entries: readonly KeepRecordEntry[];
  readonly fingerprint: string;
  readonly yesCommand: readonly string[];
};

type KeepCheckCounts = {
  readonly total: number;
  readonly valid: number;
  readonly missing: number;
  readonly changed: number;
  readonly inBin: number;
  readonly notChecked: number;
};

const encoder = new TextEncoder();

export function keepRecordPlan(
  rows: readonly KeepCheckRow[],
): KeepRecordPlan | null {
  const entries: KeepRecordEntry[] = [];
  for (const row of rows) {
    if (
      row.state === "valid" &&
      row.artifact !== null &&
      row.savedPlace === null &&
      row.place !== null &&
      row.contentHash !== null
    ) {
      entries.push({
        artifact: row.artifact,
        place: row.place,
        contentHash: row.contentHash,
      });
    }
  }
  entries.sort((left, right) =>
    left.artifact < right.artifact
      ? -1
      : left.artifact > right.artifact
        ? 1
        : 0,
  );
  if (entries.length === 0) return null;
  const fingerprint = sha256Of(encoder.encode(JSON.stringify(entries)));
  return {
    entries,
    fingerprint,
    yesCommand: ["keep", "record", "--yes", fingerprint],
  };
}

export function keepCheckCounts(
  rows: readonly KeepCheckRow[],
): KeepCheckCounts {
  let valid = 0;
  let missing = 0;
  let changed = 0;
  let inBin = 0;
  let notChecked = 0;
  for (const row of rows) {
    switch (row.state) {
      case "valid":
        valid += 1;
        break;
      case "missing":
        missing += 1;
        break;
      case "changed":
        changed += 1;
        break;
      case "in-bin":
        inBin += 1;
        break;
      case "not-checked":
        notChecked += 1;
        break;
      default: {
        const unhandled: never = row.state;
        return unhandled;
      }
    }
  }
  return { total: rows.length, valid, missing, changed, inBin, notChecked };
}

const lostNote = "A check cannot bring a lost file back.";

function recordNotesFor(
  plan: KeepRecordPlan | null,
  rows: readonly KeepCheckRow[],
): string {
  const unoffered = rows.filter(
    (row) =>
      row.state !== "valid" &&
      row.savedPlace === null &&
      row.place !== null &&
      row.contentHash !== null,
  ).length;
  const recordNote =
    plan === null
      ? ""
      : ` ${String(plan.entries.length)} valid ${plan.entries.length === 1 ? "copy has" : "copies have"} no saved Drive ID; run ${plan.yesCommand.join(" ")} to save ${plan.entries.length === 1 ? "it" : "them"}.`;
  const unofferedNote =
    unoffered === 0
      ? ""
      : ` ${String(unoffered)} other found ${unoffered === 1 ? "copy has" : "copies have"} no saved Drive ID and ${unoffered === 1 ? "was" : "were"} not valid, so ${unoffered === 1 ? "it was" : "they were"} not offered for saving.`;
  return `${recordNote}${unofferedNote}`;
}

export function keepCheckMessage(
  counts: KeepCheckCounts,
  plan: KeepRecordPlan | null,
  rows: readonly KeepCheckRow[] = [],
): string {
  if (counts.total === 0) return `Checked 0 final Artifacts. ${lostNote}`;
  const notes = recordNotesFor(plan, rows);
  if (counts.valid === counts.total)
    return `All ${String(counts.total)} final ${counts.total === 1 ? "Artifact is" : "Artifacts are"} valid. ${lostNote}${notes}`;
  return `Checked ${String(counts.total)} final ${counts.total === 1 ? "Artifact" : "Artifacts"}: ${String(counts.valid)} valid, ${String(counts.missing)} missing, ${String(counts.changed)} changed, ${String(counts.inBin)} in bin, ${String(counts.notChecked)} not checked. ${lostNote}${notes}`;
}
