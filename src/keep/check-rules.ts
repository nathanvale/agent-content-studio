import { sha256Of } from "./rules.ts";

type KeepCheckState =
  | "valid"
  | "missing"
  | "changed"
  | "in-bin"
  | "not-checked";

export type KeepCheckRow = {
  readonly artifact: string;
  readonly state: KeepCheckState;
  readonly paths: readonly string[];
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

export function keepCheckMessage(
  counts: KeepCheckCounts,
  plan: KeepRecordPlan | null,
): string {
  const recordNote =
    plan === null
      ? ""
      : ` ${String(plan.entries.length)} found ${plan.entries.length === 1 ? "copy has" : "copies have"} no saved place; run ${plan.yesCommand.join(" ")} to save ${plan.entries.length === 1 ? "it" : "them"}.`;
  if (counts.total === 0) return `Checked 0 final Artifacts. ${lostNote}`;
  if (
    counts.valid === counts.total &&
    counts.notChecked === 0 &&
    counts.missing === 0 &&
    counts.changed === 0 &&
    counts.inBin === 0
  )
    return `All ${String(counts.total)} final ${counts.total === 1 ? "Artifact is" : "Artifacts are"} valid. ${lostNote}${recordNote}`;
  return `Checked ${String(counts.total)} final ${counts.total === 1 ? "Artifact" : "Artifacts"}: ${String(counts.valid)} valid, ${String(counts.missing)} missing, ${String(counts.changed)} changed, ${String(counts.inBin)} in bin, ${String(counts.notChecked)} not checked. ${lostNote}${recordNote}`;
}
