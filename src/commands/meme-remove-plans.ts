import type { RunKey } from "../artifact/rules.ts";
import { memeRunsFromNames, parseMemeRun } from "../artifact/run-numbers.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import type { MemeRemovePlan } from "../catalogue/run-record.ts";
import { formatRemoveCommand } from "./meme-remove-text.ts";
import { listMemeRunNames } from "./meme-state.ts";
import type { CauseRefused } from "./preflight.ts";
import type { PrivateFolderSetting } from "../settings/private-folder.ts";

export function privateFolderForRemove(setting: PrivateFolderSetting):
  | {
      readonly ok: true;
      readonly path: string | null;
      readonly warnings: readonly string[];
    }
  | CauseRefused<"DOMAIN_STATE_UNREADABLE"> {
  switch (setting.status) {
    case "set":
      return { ok: true, path: setting.path, warnings: [] };
    case "not-set":
      return {
        ok: true,
        path: null,
        warnings: [
          `No private folder is set in ${setting.where}, so no Reactions were looked for.`,
        ],
      };
    case "unusable":
      return {
        ok: false,
        causeCode: "DOMAIN_STATE_UNREADABLE",
        message: `${setting.cause}, so nothing was removed. ${setting.repair}`,
      };
    default: {
      const unhandled: never = setting;
      return unhandled;
    }
  }
}

export function findRemovePlans(
  catalogue: Catalogue,
  allRuns: readonly RunKey[],
):
  | { readonly ok: true; readonly marks: readonly MemeRemovePlan[] }
  | CauseRefused<"DOMAIN_STATE_UNREADABLE"> {
  const marks: MemeRemovePlan[] = [];
  for (const candidate of allRuns) {
    const loaded = catalogue.run(candidate);
    if (loaded.kind === "unreadable")
      return {
        ok: false,
        causeCode: "DOMAIN_STATE_UNREADABLE",
        message: loaded.reason,
      };
    if (loaded.kind !== "found" || loaded.value.kind !== "active") continue;
    const { removeMark } = loaded.value;
    if (removeMark === undefined) continue;
    const { meme } = parseMemeRun(candidate);
    const other = removeMark.runs.find(
      (run) => parseMemeRun(run).meme.text !== meme.text,
    );
    if (other !== undefined)
      return {
        ok: false,
        causeCode: "DOMAIN_STATE_UNREADABLE",
        message: `Run record catalogue/runs/${candidate.text}.json is damaged: its removal of ${meme.text} names ${other.text}, which is another meme. Nothing was removed. Repair that record, then run the command again.`,
      };
    marks.push(removeMark);
  }
  return { ok: true, marks };
}

export function runsForRemove(
  marks: readonly MemeRemovePlan[],
  target: RunKey,
  requestedRuns: readonly RunKey[],
  onlyThisTry: boolean,
  privateFolder: string | null,
):
  | {
      readonly ok: true;
      readonly runs: readonly RunKey[];
      readonly activeMark: MemeRemovePlan | null;
    }
  | CauseRefused<"DOMAIN_RUN_USED"> {
  const covering = marks.filter((mark) =>
    mark.runs.some((entry) => entry.text === target.text),
  );
  const activeMark =
    covering.find((mark) => mark.onlyThisTry === onlyThisTry) ?? null;
  if (activeMark !== null)
    return (
      folderChangeRefusal(activeMark, privateFolder) ?? {
        ok: true,
        runs: activeMark.runs,
        activeMark,
      }
    );
  const [other] = onlyThisTry ? covering : marks;
  return other === undefined
    ? { ok: true, runs: requestedRuns, activeMark: null }
    : {
        ok: false,
        causeCode: "DOMAIN_RUN_USED",
        message: `A removal is already in progress for ${other.target.text}. Finish it first with: ${formatRemoveCommand(other)}`,
      };
}

function folderChangeRefusal(
  mark: MemeRemovePlan,
  privateFolder: string | null,
): CauseRefused<"DOMAIN_RUN_USED"> | null {
  if (mark.privateFolder === privateFolder) return null;
  const before =
    mark.privateFolder === null
      ? "no private folder set"
      : `the private folder ${mark.privateFolder}`;
  return {
    ok: false,
    causeCode: "DOMAIN_RUN_USED",
    message: `The removal of ${mark.target.text} began with ${before}, and that Setting has changed, so its Reactions could be missed. Set it back, then finish with: ${formatRemoveCommand(mark)}`,
  };
}

export function leftRunsText(
  allRuns: readonly RunKey[],
  covered: readonly RunKey[],
): readonly string[] {
  const names = new Set(covered.map((entry) => entry.text));
  return allRuns
    .filter((entry) => !names.has(entry.text))
    .map(
      (entry) =>
        `Run ${entry.text} was made after this removal began, so it stays.`,
    );
}

export async function readLeftRunsText(
  catalogue: Catalogue,
  meme: RunKey,
  covered: readonly RunKey[],
): Promise<readonly string[]> {
  const listed = await listMemeRunNames(catalogue);
  if (!listed.ok)
    return [
      `Tries made during this removal could not be looked for: ${listed.message}`,
    ];
  const now = memeRunsFromNames(meme, listed.runs, listed.artifacts);
  return leftRunsText(
    now.map((entry) => entry.run),
    covered,
  );
}
