import { RunKey } from "../artifact/rules.ts";
import { runSpendingFromLeft } from "./left/rules.ts";
import type { LeftRunSpending } from "./left/rules.ts";
import { unreadableSpending } from "./lock.ts";
import type { SpendingResult } from "./lock.ts";
import type { SpendingRecord } from "./record.ts";
import type { RunSpending, SpendingRunView } from "./rules.ts";

export type SpendingRunRecord =
  | {
      readonly kind: "active" | "infographic";
      readonly run: RunKey;
      readonly askedBy: string;
      readonly spending?: RunSpending;
    }
  | {
      readonly kind: "left";
      readonly run: RunKey;
      readonly askedBy: string;
      readonly spending?: LeftRunSpending;
    };

type RunLoaded<R extends SpendingRunRecord> =
  | { readonly kind: "found"; readonly value: R }
  | { readonly kind: "missing" }
  | { readonly kind: "unreadable"; readonly reason: string };

export type SpendingCatalogue<R extends SpendingRunRecord = SpendingRunRecord> =
  {
    readonly root: string;
    folderNames(folder: "runs"): Promise<
      | { readonly kind: "listed"; readonly names: readonly string[] }
      | {
          readonly kind: "unlisted";
          readonly folder: string;
          readonly code: string;
        }
    >;
    run(run: RunKey): RunLoaded<R>;
    writeRun(record: R): Promise<void>;
  };

export function spendingViewOf(
  record: SpendingRunRecord,
): RunSpending | undefined {
  if (record.spending === undefined) return undefined;
  return record.kind === "left"
    ? runSpendingFromLeft(record.spending)
    : record.spending;
}

export async function readAllRunRecords<R extends SpendingRunRecord>(
  catalogue: SpendingCatalogue<R>,
): Promise<SpendingResult<ReadonlyMap<string, R>>> {
  const listed = await catalogue.folderNames("runs");
  if (listed.kind === "unlisted")
    return unreadableSpending(
      `Catalogue folder ${listed.folder} cannot be listed (${listed.code}).`,
    );
  const runs = new Map<string, R>();
  const names = listed.names.filter((name) => !name.startsWith("."));
  for (const entry of names.toSorted()) {
    const displayPath = `catalogue/runs/${entry}`;
    if (!entry.endsWith(".json"))
      return unreadableSpending(
        `Unexpected file ${displayPath} in runs folder cannot be read as a Run record.`,
      );
    const parsedKey = RunKey.parse(entry.slice(0, -".json".length));
    if (!parsedKey.ok)
      return unreadableSpending(
        `File ${displayPath} does not have a valid Run key name.`,
      );
    const loaded = catalogue.run(parsedKey.value);
    if (loaded.kind !== "found")
      return unreadableSpending(
        loaded.kind === "unreadable"
          ? `Run record ${displayPath} is damaged: ${loaded.reason}.`
          : `Run record ${displayPath} disappeared while reading spending records.`,
      );
    runs.set(parsedKey.value.text, loaded.value);
  }
  return { ok: true, value: runs };
}

export function readSpendingRuns<R extends SpendingRunRecord>(
  runs: ReadonlyMap<string, R>,
): SpendingResult<{
  readonly spendingRuns: readonly SpendingRunView[];
  readonly maxOrder: number;
}> {
  const spendingRuns: SpendingRunView[] = [];
  const seenOrders = new Map<number, string>();
  let maxOrder = 0;
  for (const [name, record] of runs) {
    const spending = spendingViewOf(record);
    if (spending === undefined) continue;
    const prior = seenOrders.get(spending.order);
    if (prior !== undefined)
      return unreadableSpending(
        `Run records catalogue/runs/${prior}.json and catalogue/runs/${name}.json share the same spending order.`,
      );
    seenOrders.set(spending.order, name);
    if (spending.order > maxOrder) maxOrder = spending.order;
    spendingRuns.push({
      run: name,
      label: record.askedBy,
      spending,
    });
  }
  return { ok: true, value: { spendingRuns, maxOrder } };
}

export function checkListedRuns<R extends SpendingRunRecord>(
  spendingRecord: SpendingRecord,
  runs: ReadonlyMap<string, R>,
  exceptRun: string | undefined,
): SpendingResult<true> {
  for (const listed of spendingRecord.runs) {
    if (listed.run === exceptRun) continue;
    const found = runs.get(listed.run);
    if (found === undefined || found.spending === undefined)
      return unreadableSpending(
        `Run record catalogue/runs/${listed.run}.json is missing its spending record listed in catalogue/spending/spending.json.`,
      );
    if (found.spending.order < listed.order)
      return unreadableSpending(
        `Run record catalogue/runs/${listed.run}.json does not agree with catalogue/spending/spending.json.`,
      );
  }
  return { ok: true, value: true };
}
