import { RunKey } from "../artifact/rules.ts";
import { memeRunsFromNames, parseMemeRun } from "../artifact/run-numbers.ts";
import type { ArtifactRecord, Catalogue } from "../catalogue/catalogue.ts";
import type { MemeRemovePlan } from "../catalogue/run-record.ts";
import { localDayMonth } from "../spending/rules.ts";
import { listMemeRunNames } from "./meme-state.ts";
import type { CauseRefused } from "./preflight.ts";

export type RemovePlaceItem = {
  readonly place: string;
  readonly run: string;
  readonly detail: string;
  readonly path?: string;
  readonly drivePlace?: string;
  readonly binPurgeDate?: string;
};

export type LeftPlaceItem = {
  readonly place: string;
  readonly run: string;
  readonly path?: string;
  readonly detail: string;
};

export type RefusedPlace = {
  readonly place: string;
  readonly run: string;
  readonly path?: string;
  readonly cause: string;
  readonly repair: string;
};

export type RemoveReport = {
  readonly target: string;
  readonly meme: string;
  readonly onlyThisTry: boolean;
  readonly runs: readonly string[];
  readonly removed: readonly RemovePlaceItem[];
  readonly left: readonly LeftPlaceItem[];
  readonly cannotReach: readonly string[];
  readonly warnings: readonly string[];
  readonly yesCommand: readonly string[];
  readonly failedPlace: RefusedPlace | null;
};

const baseCannotReach: readonly string[] = [
  "messages already sent",
  "the other person's phone",
  "backups such as Time Machine",
  "Git history of the private folder",
  "Reactions in a private folder this tool used before",
  "files copied elsewhere",
  "temporary files on this Mac from an upload that was cut off",
  "the files the person made the meme from",
];

type DrawnBy = {
  readonly record:
    | {
        readonly kind: "active";
        readonly imageStudio: { readonly kind: "hand-in" | "studio" };
      }
    | { readonly kind: "left"; readonly spending?: unknown };
};

export function otherPlacesList(tries: readonly DrawnBy[]): readonly string[] {
  if (
    tries.some(({ record }) =>
      record.kind === "active"
        ? record.imageStudio.kind === "studio"
        : record.spending !== undefined,
    )
  )
    return [...baseCannotReach, "OpenAI's own copy"];
  return tries.some(({ record }) => record.kind === "left")
    ? [...baseCannotReach, "OpenAI's own copy, if OpenAI drew the picture"]
    : baseCannotReach;
}

export function driveBinEndDay(nowMs: number, timeZone: string): string {
  return localDayMonth(nowMs + 30 * 24 * 60 * 60 * 1000, timeZone).day;
}

export function removeYesCommand(
  target: RunKey,
  onlyThisTry: boolean,
  yes: string,
): readonly string[] {
  return [
    "meme",
    "remove",
    target.text,
    ...(onlyThisTry ? ["--only-this-try"] : []),
    "--yes",
    yes,
  ];
}

export function formatRemoveCommand(mark: MemeRemovePlan): string {
  return removeYesCommand(mark.target, mark.onlyThisTry, mark.yes).join(" ");
}

export async function activeRemovePlanFor(
  catalogue: Catalogue,
  run: RunKey,
): Promise<
  | { readonly ok: true; readonly mark: MemeRemovePlan | null }
  | CauseRefused<"DOMAIN_STATE_UNREADABLE">
> {
  const listed = await listMemeRunNames(catalogue);
  if (!listed.ok) return listed;
  const { meme } = parseMemeRun(run);
  const discovered = memeRunsFromNames(meme, listed.runs, listed.artifacts);
  for (const entry of discovered) {
    const loaded = catalogue.run(entry.run);
    if (loaded.kind === "unreadable") {
      if (entry.run.text === run.text)
        return {
          ok: false,
          causeCode: "DOMAIN_STATE_UNREADABLE",
          message: loaded.reason,
        };
      continue;
    }
    if (
      loaded.kind === "found" &&
      loaded.value.kind === "active" &&
      loaded.value.removeMark !== undefined &&
      loaded.value.removeMark.runs.some((item) => item.text === run.text)
    )
      return { ok: true, mark: loaded.value.removeMark };
  }
  return { ok: true, mark: null };
}

export function leftRunText(
  catalogue: Catalogue,
  run: RunKey,
  listed: {
    readonly runs: readonly string[];
    readonly artifacts: readonly string[];
  },
): string {
  const { meme } = parseMemeRun(run);
  const survivor = memeRunsFromNames(meme, listed.runs, listed.artifacts).find(
    (entry) => {
      const loaded = catalogue.run(entry.run);
      return (
        loaded.kind === "found" &&
        loaded.value.kind === "active" &&
        loaded.value.removeMark === undefined
      );
    },
  );
  const next =
    memeRemoveRefusal(catalogue, run, listed) ??
    (survivor === undefined
      ? null
      : `Run meme make plan --try-again ${survivor.run.text} to plan a new try.`);
  return `Run ${run.text} was removed and cannot be used again.${next === null ? "" : ` ${next}`}`;
}

type RemoveRefusal = CauseRefused<
  "DOMAIN_RUN_USED" | "DOMAIN_STATE_UNREADABLE"
>;

export function memeRemoveRefusal(
  catalogue: Catalogue,
  run: RunKey,
  listed: {
    readonly runs: readonly string[];
    readonly artifacts: readonly string[];
  },
): string | null {
  const { meme } = parseMemeRun(run);
  const records = memeRunsFromNames(
    meme,
    listed.runs,
    listed.artifacts,
  ).flatMap((entry) => {
    const loaded = catalogue.run(entry.run);
    return loaded.kind === "found" ? [loaded.value] : [];
  });
  for (const record of records)
    if (record.kind === "active" && record.removeMark?.onlyThisTry === false)
      return `Meme ${meme.text} is being removed. Finish it with: ${formatRemoveCommand(record.removeMark)}`;
  return records.length > 0 && records.every((record) => record.kind === "left")
    ? `Meme ${meme.text} was removed, so no new try can be made from it.`
    : null;
}

export async function runRemoveRefusal(
  catalogue: Catalogue,
  run: RunKey,
  what: string,
): Promise<RemoveRefusal | null> {
  const found = await activeRemovePlanFor(catalogue, run);
  if (!found.ok) return found;
  if (found.mark === null) return null;
  return {
    ok: false,
    causeCode: "DOMAIN_RUN_USED",
    message: `${what} is being removed. Finish it with: ${formatRemoveCommand(found.mark)}`,
  };
}

export async function artifactRemoveRefusal(
  catalogue: Catalogue,
  artifact: ArtifactRecord,
): Promise<RemoveRefusal | null> {
  if (artifact.kind !== "meme-image") return null;
  const run = RunKey.parse(artifact.key.text.slice("art-".length));
  if (!run.ok) return null;
  return runRemoveRefusal(
    catalogue,
    run.value,
    `Artifact ${artifact.key.text}`,
  );
}

export function handedInPlaceOf(run: string, path: string): LeftPlaceItem {
  return {
    place: "hand-in",
    run,
    path,
    detail: `Handed-in picture for ${run} left where you put it`,
  };
}

function leftText(items: readonly LeftPlaceItem[]): string {
  return items
    .map(({ detail, path }) =>
      path === undefined ? detail : `${detail} (${path})`,
    )
    .join("; ");
}

export function formatRemoveUnchanged(report: RemoveReport): string {
  const what = report.onlyThisTry
    ? `Run ${report.target}`
    : `Meme ${report.meme}`;
  const left = leftText(report.left);
  return `${what} is already removed; nothing changed. Left: ${left}. Cannot reach: ${report.cannotReach.join(", ")}.`;
}

export function formatRemoveMessage(report: RemoveReport): string {
  const removedPart =
    report.removed.length === 0
      ? "Removed: no copies needed removal."
      : `Removed: ${report.removed.map((item) => item.detail).join("; ")}.`;
  const leftPart =
    report.left.length === 0
      ? "Left: no local paths listed."
      : `Left: ${leftText(report.left)}.`;
  const cannotReachPart = `Cannot reach: ${report.cannotReach.join(", ")}.`;
  const warningPart =
    report.warnings.length === 0 ? "" : ` ${report.warnings.join(" ")}`;
  if (report.failedPlace !== null) {
    const where =
      report.failedPlace.path === undefined
        ? `${report.failedPlace.place} for ${report.failedPlace.run}`
        : `${report.failedPlace.place} (${report.failedPlace.path}) for ${report.failedPlace.run}`;
    return `Removal stopped at ${where}: ${report.failedPlace.cause}. ${report.failedPlace.repair} ${removedPart} ${leftPart}${warningPart} ${cannotReachPart} Finish with: ${report.yesCommand.join(" ")}`;
  }
  return `${removedPart} ${leftPart}${warningPart} ${cannotReachPart}`;
}
