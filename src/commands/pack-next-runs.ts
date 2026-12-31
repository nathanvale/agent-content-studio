import { RunKey } from "../artifact/rules.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import { findRun, listMemeRunNames } from "./meme-state.ts";

const shownRuns = 5;

function isUnfinished({
  record,
  artifact,
}: Extract<ReturnType<typeof findRun>, { readonly kind: "found" }>): boolean {
  if (record.kind === "left" || artifact !== null) return false;
  const ending = record.spending?.ending;
  return ending !== "blocked" && ending !== "failed";
}

export async function unfinishedRunsIn(
  catalogue: Catalogue,
): Promise<readonly string[] | null> {
  const listed = await listMemeRunNames(catalogue);
  if (!listed.ok) return null;
  const unfinished: string[] = [];
  for (const name of listed.runs) {
    if (name.startsWith(".")) continue;
    const run = RunKey.parse(name.replace(/\.json$/, ""));
    if (!run.ok) return null;
    const found = findRun(catalogue, run.value);
    if (found.kind === "infographic") continue;
    if (found.kind !== "found") return null;
    if (isUnfinished(found)) unfinished.push(run.value.text);
  }
  return unfinished;
}

export function unfinishedRunsText(runs: readonly string[] | null): string {
  if (runs === null)
    return " Unfinished meme Runs could not be checked. Run state report to see why.";
  if (runs.length === 0) return "";
  const shown = runs.slice(0, shownRuns).join(", ");
  const more =
    runs.length > shownRuns
      ? ` and ${String(runs.length - shownRuns)} more`
      : "";
  return ` Before you say yes: these meme Runs have no saved picture yet: ${shown}${more}. If one uses an Archetype that changes here, its yes will stop working, so finish it first.`;
}
