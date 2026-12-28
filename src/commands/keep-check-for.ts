import type { ProgramsCapability } from "agent-cli-kernel";
import { ArtifactKey } from "../artifact/rules.ts";
import type { ArtifactRecord } from "../catalogue/artifact-record.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import type { KeepCheckRow } from "../keep/check-rules.ts";
import type { KeepCheckAnswer } from "../keep/rules.ts";
import type { KeepPort, Ports } from "../shared/ports.ts";
import { causeFrom } from "./change-ending.ts";
import { expectedCopyFor } from "./keep-expected.ts";
import { keepInspectFor } from "./preflight.ts";
import type { CauseRefused } from "./preflight.ts";

type CheckedItem = {
  readonly row: KeepCheckRow;
  readonly driveTried: boolean;
  readonly driveAnswered: boolean;
};

function rowFromAnswer(
  record: ArtifactRecord,
  answer: KeepCheckAnswer,
): KeepCheckRow {
  const savedPlace = record.kept?.place ?? null;
  const contentHash = record.kept?.contentHash ?? null;
  switch (answer.kind) {
    case "valid":
      return {
        artifact: record.key.text,
        state: "valid",
        paths: [],
        place: answer.place,
        savedPlace,
        contentHash,
        cause: null,
        repair: null,
      };
    case "missing":
      return {
        artifact: record.key.text,
        state: "missing",
        paths: answer.paths,
        place: answer.place,
        savedPlace,
        contentHash,
        cause: null,
        repair: null,
      };
    case "changed":
      return {
        artifact: record.key.text,
        state: "changed",
        paths: answer.paths,
        place: answer.place,
        savedPlace,
        contentHash,
        cause: null,
        repair: null,
      };
    case "in-bin":
      return {
        artifact: record.key.text,
        state: "in-bin",
        paths: answer.paths,
        place: answer.place,
        savedPlace,
        contentHash,
        cause: null,
        repair: null,
      };
    case "not-checked":
      return {
        artifact: record.key.text,
        state: "not-checked",
        paths: [],
        place: answer.place,
        savedPlace,
        contentHash,
        cause: answer.cause,
        repair: answer.repair,
      };
    default: {
      const unhandled: never = answer;
      return unhandled;
    }
  }
}

async function checkOneArtifact(
  catalogue: Catalogue,
  keep: KeepPort,
  record: ArtifactRecord,
): Promise<CheckedItem> {
  const expected = expectedCopyFor(catalogue, record);
  if (!expected.ok)
    return {
      row: {
        artifact: record.key.text,
        state: "not-checked",
        paths: [],
        place: record.kept?.place ?? null,
        savedPlace: record.kept?.place ?? null,
        contentHash: record.kept?.contentHash ?? null,
        cause: expected.cause,
        repair: expected.repair,
      },
      driveTried: false,
      driveAnswered: false,
    };
  try {
    const savedPlace = record.kept?.place;
    const answer = await keep.check({
      contentHash: expected.copy.contentHash,
      entries: expected.entries,
      ...(savedPlace !== undefined ? { place: savedPlace } : {}),
    });
    return {
      row: rowFromAnswer(record, answer),
      driveTried: true,
      driveAnswered: answer.kind !== "not-checked" || answer.scope === "copy",
    };
  } catch (error) {
    return {
      row: {
        artifact: record.key.text,
        state: "not-checked",
        paths: [],
        place: record.kept?.place ?? null,
        savedPlace: record.kept?.place ?? null,
        contentHash: record.kept?.contentHash ?? null,
        cause: causeFrom(error).reason,
        repair: "Check the Keep Adapter, then run keep check again.",
      },
      driveTried: true,
      driveAnswered: false,
    };
  }
}

function unreadableRow(reason: string, entryPath?: string): KeepCheckRow {
  let artifact: string | null = null;
  let cause = reason;
  if (
    entryPath !== undefined &&
    !entryPath.includes("/") &&
    !entryPath.includes("\\") &&
    entryPath.endsWith(".json")
  ) {
    const parsed = ArtifactKey.parse(entryPath.slice(0, -".json".length));
    if (parsed.ok) artifact = parsed.value.text;
    else cause = `${reason} (filename ${entryPath} is not an Artifact key)`;
  } else if (entryPath !== undefined) {
    cause = `${reason} (filename ${entryPath} is not an Artifact key)`;
  }
  return {
    artifact,
    state: "not-checked",
    paths: [],
    place: null,
    savedPlace: null,
    contentHash: null,
    cause,
    repair:
      "Repair the unreadable Artifact record in user state, then run keep check again.",
  };
}

function firstRefusalOf(
  current: { readonly cause: string; readonly repair: string } | null,
  row: KeepCheckRow,
): { readonly cause: string; readonly repair: string } | null {
  return current === null && row.cause !== null && row.repair !== null
    ? { cause: row.cause, repair: row.repair }
    : current;
}

export async function keepCheckFor(
  adapter: Ports["keep"],
  inspect: ProgramsCapability["inspect"],
  catalogue: Catalogue,
): Promise<
  | { readonly ok: true; readonly rows: readonly KeepCheckRow[] }
  | CauseRefused<
      | "DOMAIN_ADAPTER_MISSING"
      | "DOMAIN_KEEP_REFUSED"
      | "DOMAIN_STATE_UNREADABLE"
    >
> {
  const keep = keepInspectFor(adapter, inspect);
  if (!keep.ok) return keep;
  const listed = await catalogue.list();
  if (listed.kind === "unlisted")
    return {
      ok: false,
      causeCode: "DOMAIN_STATE_UNREADABLE",
      message: `The catalogue folder ${listed.folder} under the state folder cannot be listed (${listed.code}).`,
    };
  const rows: KeepCheckRow[] = [];
  let driveTried = 0;
  let driveAnswered = 0;
  let firstRefusal: { readonly cause: string; readonly repair: string } | null =
    null;
  for (const item of listed.artifacts) {
    if (item.kind === "unreadable") {
      rows.push(unreadableRow(item.reason, item.path));
      continue;
    }
    if (item.kind !== "found" || item.value.stage !== "final") continue;
    const checked = await checkOneArtifact(catalogue, keep.port, item.value);
    rows.push(checked.row);
    if (!checked.driveTried) continue;
    driveTried += 1;
    if (checked.driveAnswered) driveAnswered += 1;
    else firstRefusal = firstRefusalOf(firstRefusal, checked.row);
  }
  if (driveTried > 0 && driveAnswered === 0 && firstRefusal !== null)
    return {
      ok: false,
      causeCode: "DOMAIN_KEEP_REFUSED",
      message: `${firstRefusal.cause}. ${firstRefusal.repair}`,
    };
  return { ok: true, rows };
}
