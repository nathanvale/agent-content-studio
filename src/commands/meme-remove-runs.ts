import { ArtifactKey, requestKeyFor } from "../artifact/rules.ts";
import type { RunKey } from "../artifact/rules.ts";
import { memeRunsFromNames, parseMemeRun } from "../artifact/run-numbers.ts";
import type { MemeImageRecord } from "../catalogue/artifact-record.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import {
  checkCataloguePath,
  listPartialPathsFor,
} from "../catalogue/remove.ts";
import type {
  ActiveRunRecord,
  LeftRunRecord,
  MemeRemovePlan,
  RunRecord,
} from "../catalogue/run-record.ts";
import { handedInPictureAt } from "../handed-in/image-studio.ts";
import { sha256Of } from "../keep/rules.ts";
import { listReactionPaths } from "../reaction/remove.ts";
import { memeRunFrom } from "./meme-flags.ts";
import {
  driveCopyFor,
  otherArtifactNames,
  keepHashForRemove,
  type DriveCopyPlan,
} from "./meme-remove-copies.ts";
import {
  findRemovePlans,
  leftRunsText,
  privateFolderForRemove,
  runsForRemove,
} from "./meme-remove-plans.ts";
import { removeYesCommand } from "./meme-remove-text.ts";
import { listMemeRunNames, notMemeRunText } from "./meme-state.ts";
import {
  handedInFolderOf,
  imageStudioAdapterOf,
  keepImageStudioAdapter,
} from "./meme-studio.ts";
import type { CauseRefused } from "./preflight.ts";
import type { Wiring } from "./wiring.ts";

export type ActiveTryPlan = {
  readonly kind: "active";
  readonly run: RunKey;
  readonly number: number;
  readonly record: ActiveRunRecord;
  readonly artifact: MemeImageRecord | null;
  readonly driveCopy: DriveCopyPlan | null;
  readonly driveWarning: string | null;
  readonly reactionPaths: readonly string[];
  readonly stateFilePaths: readonly string[];
  readonly artifactPath: string | null;
  readonly runPath: string;
  readonly handedInPath: string | null;
};

type LeftTryPlan = {
  readonly kind: "left";
  readonly run: RunKey;
  readonly number: number;
  readonly record: LeftRunRecord;
  readonly runPath: string;
  readonly handedInPath: string | null;
};

export type RemoveTryPlan = ActiveTryPlan | LeftTryPlan;

export type RemoveRunsPlan = {
  readonly target: RunKey;
  readonly meme: RunKey;
  readonly onlyThisTry: boolean;
  readonly tries: readonly RemoveTryPlan[];
  readonly activeMark: MemeRemovePlan | null;
  readonly unfinishedCopies: MemeRemovePlan["unfinishedCopies"];
  readonly fingerprint: string;
  readonly yesCommand: readonly string[];
  readonly alreadyComplete: boolean;
  readonly privateFolder: string | null;
  readonly warnings: readonly string[];
};

export type RemoveRunsCause =
  | "DOMAIN_RUN_KEY_INVALID"
  | "DOMAIN_RUN_UNKNOWN"
  | "DOMAIN_RUN_USED"
  | "DOMAIN_STATE_UNREADABLE";

function removeDigestOf(input: {
  readonly onlyThisTry: boolean;
  readonly meme: RunKey;
  readonly tries: readonly RemoveTryPlan[];
}): string {
  const payload = {
    version: 1,
    onlyThisTry: input.onlyThisTry,
    meme: input.meme.text,
    tries: input.tries.map((entry) =>
      entry.kind === "left"
        ? {
            run: entry.run.text,
            left: true,
            imageSha256: null,
            driveCopy: null,
          }
        : {
            run: entry.run.text,
            left: false,
            imageSha256: entry.artifact?.imageSha256 ?? null,
            reactions: entry.reactionPaths,
            driveCopy:
              entry.driveCopy === null
                ? null
                : {
                    contentHash: entry.driveCopy.contentHash,
                    place: entry.driveCopy.place ?? null,
                    keepFolder: entry.driveCopy.keepFolder ?? null,
                    finished: entry.driveCopy.finished,
                    sharedWith: entry.driveCopy.sharedWith,
                  },
          },
    ),
  };
  return sha256Of(new TextEncoder().encode(JSON.stringify(payload)));
}

function existingPathsFor(
  root: string,
  candidates: readonly string[],
):
  | { readonly ok: true; readonly paths: readonly string[] }
  | CauseRefused<"DOMAIN_STATE_UNREADABLE"> {
  const found: string[] = [];
  for (const path of candidates) {
    const checked = checkCataloguePath(root, path);
    if (checked.kind === "refused")
      return {
        ok: false,
        causeCode: "DOMAIN_STATE_UNREADABLE",
        message: checked.reason,
      };
    if (checked.kind === "present") found.push(checked.path);
    const temps = listPartialPathsFor(root, path);
    if (!temps.ok)
      return {
        ok: false,
        causeCode: "DOMAIN_STATE_UNREADABLE",
        message: temps.reason,
      };
    for (const temp of temps.paths) found.push(temp);
  }
  return { ok: true, paths: found };
}

function partialRunPathsFor(
  root: string,
  runPath: string,
): ReturnType<typeof existingPathsFor> {
  const refused = (message: string) =>
    ({
      ok: false,
      causeCode: "DOMAIN_STATE_UNREADABLE",
      message,
    }) as const;
  const partials = listPartialPathsFor(root, runPath);
  if (!partials.ok) return refused(partials.reason);
  for (const path of partials.paths) {
    const checked = checkCataloguePath(root, path);
    if (checked.kind === "refused") return refused(checked.reason);
  }
  return partials;
}

export function stateCandidatesFor(
  catalogue: Catalogue,
  artifactKey: ArtifactKey,
  referenceCount: number,
  keepContentHash: string | null,
): readonly string[] {
  const maxRefs = Math.max(4, referenceCount);
  const refs: string[] = [];
  for (let index = 1; index <= maxRefs; index += 1) {
    refs.push(catalogue.referencePath(artifactKey, index));
  }
  return [
    catalogue.imagePath(artifactKey, "preview"),
    catalogue.imagePath(artifactKey, "final"),
    ...refs,
    catalogue.conceptPath(artifactKey),
    ...(keepContentHash === null
      ? []
      : [catalogue.keepPlacePath(keepContentHash)]),
  ];
}

function handedInPathOf(
  handedInFolder: () => string | null,
  run: RunKey,
): string | null {
  const folder = handedInFolder();
  return folder === null ? null : handedInPictureAt(folder, run);
}

type TryScope = {
  readonly mark: MemeRemovePlan | null;
  readonly others: readonly string[];
  readonly privateFolder: string | null;
  readonly handedInFolder: () => string | null;
};

function inspectActiveTry(
  catalogue: Catalogue,
  run: RunKey,
  number: number,
  record: ActiveRunRecord,
  scope: TryScope,
):
  | { readonly ok: true; readonly plan: ActiveTryPlan }
  | CauseRefused<"DOMAIN_RUN_USED" | "DOMAIN_STATE_UNREADABLE"> {
  const key = ArtifactKey.forRun(run);
  const loadedArtifact = catalogue.artifact(key);
  if (loadedArtifact.kind === "unreadable")
    return {
      ok: false,
      causeCode: "DOMAIN_STATE_UNREADABLE",
      message: loadedArtifact.reason,
    };
  let artifact: MemeImageRecord | null = null;
  if (loadedArtifact.kind === "found") {
    if (loadedArtifact.value.kind !== "meme-image")
      return {
        ok: false,
        causeCode: "DOMAIN_RUN_USED",
        message: `Only memes can be removed; ${run.text} belongs to an ${loadedArtifact.value.kind} Artifact.`,
      };
    artifact = loadedArtifact.value;
  }
  const drive = driveCopyFor(
    catalogue,
    run,
    artifact,
    scope.mark,
    scope.others,
  );
  if (!drive.ok) return drive;
  const reactions = listReactionPaths(scope.privateFolder, key);
  if (!reactions.ok)
    return {
      ok: false,
      causeCode: "DOMAIN_STATE_UNREADABLE",
      message: reactions.reason,
    };
  const refCount = artifact?.provenance.references.length ?? 0;
  const stateFiles = existingPathsFor(
    catalogue.root,
    stateCandidatesFor(catalogue, key, refCount, keepHashForRemove(drive.copy)),
  );
  if (!stateFiles.ok) return stateFiles;
  const runPath = catalogue.runPath(run);
  const partialRuns = partialRunPathsFor(catalogue.root, runPath);
  if (!partialRuns.ok) return partialRuns;
  const artPath = catalogue.artifactPath(key);
  const artCheck = checkCataloguePath(catalogue.root, artPath);
  if (artCheck.kind === "refused")
    return {
      ok: false,
      causeCode: "DOMAIN_STATE_UNREADABLE",
      message: artCheck.reason,
    };
  const handedInPath =
    record.imageStudio.kind === "hand-in"
      ? handedInPathOf(scope.handedInFolder, run)
      : null;
  return {
    ok: true,
    plan: {
      kind: "active",
      run,
      number,
      record,
      artifact,
      driveCopy: drive.copy,
      driveWarning: drive.warning,
      reactionPaths: reactions.entries.map((entry) => entry.path),
      stateFilePaths: [...stateFiles.paths, ...partialRuns.paths],
      artifactPath: artCheck.kind === "present" ? artPath : null,
      runPath,
      handedInPath,
    },
  };
}

function checkAudioRefusal(
  catalogue: Catalogue,
  run: RunKey,
): CauseRefused<"DOMAIN_RUN_USED" | "DOMAIN_STATE_UNREADABLE"> | null {
  const artKey = ArtifactKey.forRun(run);
  const art = catalogue.artifact(artKey);
  if (art.kind === "unreadable")
    return {
      ok: false,
      causeCode: "DOMAIN_STATE_UNREADABLE",
      message: art.reason,
    };
  if (art.kind === "found" && art.value.kind !== "meme-image")
    return {
      ok: false,
      causeCode: "DOMAIN_RUN_USED",
      message: `Only memes can be removed; ${run.text} belongs to an ${art.value.kind} Artifact.`,
    };
  const job = catalogue.job(requestKeyFor(run.text, "preview"));
  if (job.kind === "unreadable")
    return {
      ok: false,
      causeCode: "DOMAIN_STATE_UNREADABLE",
      message: job.reason,
    };
  if (job.kind === "found")
    return {
      ok: false,
      causeCode: "DOMAIN_RUN_USED",
      message: `Only memes can be removed; ${run.text} belongs to an audio Artifact.`,
    };
  return null;
}

function inspectTry(
  catalogue: Catalogue,
  run: RunKey,
  scope: TryScope,
):
  | { readonly ok: true; readonly plan: RemoveTryPlan }
  | CauseRefused<"DOMAIN_RUN_USED" | "DOMAIN_STATE_UNREADABLE"> {
  const loaded: ReturnType<Catalogue["run"]> = catalogue.run(run);
  if (loaded.kind !== "found")
    return {
      ok: false,
      causeCode: "DOMAIN_STATE_UNREADABLE",
      message:
        loaded.kind === "unreadable"
          ? loaded.reason
          : `Run record catalogue/runs/${run.text}.json is missing while files for ${run.text} exist in user state.`,
    };
  const record: RunRecord = loaded.value;
  if (record.kind === "infographic")
    return {
      ok: false,
      causeCode: "DOMAIN_RUN_USED",
      message: `${notMemeRunText(run)} Nothing was removed.`,
    };
  const { number } = parseMemeRun(run);
  if (record.kind === "active")
    return inspectActiveTry(catalogue, run, number, record, scope);
  const runPath = catalogue.runPath(run);
  const handedInPath = handedInPathOf(scope.handedInFolder, run);
  return {
    ok: true,
    plan: { kind: "left", run, number, record, runPath, handedInPath },
  };
}

function inspectTries(
  catalogue: Catalogue,
  runs: readonly RunKey[],
  scope: TryScope,
):
  | { readonly ok: true; readonly tries: readonly RemoveTryPlan[] }
  | CauseRefused<"DOMAIN_RUN_USED" | "DOMAIN_STATE_UNREADABLE"> {
  const tries: RemoveTryPlan[] = [];
  for (const run of runs) {
    const inspected = inspectTry(catalogue, run, scope);
    if (!inspected.ok) return inspected;
    tries.push(inspected.plan);
  }
  return { ok: true, tries };
}

function unfinishedCopiesOf(
  tries: readonly RemoveTryPlan[],
): RemoveRunsPlan["unfinishedCopies"] {
  return tries.flatMap((entry): RemoveRunsPlan["unfinishedCopies"] => {
    if (entry.kind === "left") return [];
    const { run, driveCopy, driveWarning } = entry;
    if (driveWarning !== null) return [{ run, contentHash: null }];
    return driveCopy === null || driveCopy.finished
      ? []
      : [{ run, contentHash: driveCopy.contentHash }];
  });
}

function warningsFor(
  tries: readonly RemoveTryPlan[],
  folderWarnings: readonly string[],
  laterTries: readonly string[],
): readonly string[] {
  const active = tries.filter((entry) => entry.kind === "active");
  return [
    ...(active.length === 0 ? [] : folderWarnings),
    ...active.flatMap(({ driveWarning }) =>
      driveWarning === null ? [] : [driveWarning],
    ),
    ...laterTries,
  ];
}

export async function inspectRemoveRuns(
  wiring: Wiring,
  catalogue: Catalogue,
  rawTarget: string,
  onlyThisTry: boolean,
  readStudio: () => ReturnType<
    typeof imageStudioAdapterOf
  > = keepImageStudioAdapter(wiring.ports.imageStudio),
): Promise<
  | { readonly ok: true; readonly plan: RemoveRunsPlan }
  | CauseRefused<RemoveRunsCause>
> {
  const parsed = memeRunFrom(rawTarget);
  if (!parsed.ok) return parsed;
  const target = parsed.run;
  const audioRefusal = checkAudioRefusal(catalogue, target);
  if (audioRefusal !== null) return audioRefusal;
  const listed = await listMemeRunNames(catalogue);
  if (!listed.ok) return listed;
  const folder = privateFolderForRemove(wiring.privateFolder());
  if (!folder.ok) return folder;
  const { meme } = parseMemeRun(target);
  const allMemeRuns = memeRunsFromNames(
    meme,
    listed.runs,
    listed.artifacts,
  ).map((entry) => entry.run);
  if (!allMemeRuns.some((entry) => entry.text === target.text))
    return {
      ok: false,
      causeCode: "DOMAIN_RUN_UNKNOWN",
      message: `No meme Run ${target.text} is in user state.`,
    };
  const marked = findRemovePlans(catalogue, allMemeRuns);
  if (!marked.ok) return marked;
  const scope = runsForRemove(
    marked.marks,
    target,
    onlyThisTry ? [target] : allMemeRuns,
    onlyThisTry,
    folder.path,
  );
  if (!scope.ok) return scope;
  const { activeMark } = scope;
  let cachedHandedInFolder: string | null | undefined;
  const handedInFolder = () => {
    if (cachedHandedInFolder === undefined)
      cachedHandedInFolder = handedInFolderOf(
        readStudio(),
        wiring.ports.recordedImageStudios,
      );
    return cachedHandedInFolder;
  };
  const inspected = inspectTries(catalogue, scope.runs, {
    mark: activeMark,
    others: otherArtifactNames(listed.artifacts, scope.runs),
    privateFolder: folder.path,
    handedInFolder,
  });
  if (!inspected.ok) return inspected;
  const { tries } = inspected;
  const yes = activeMark?.yes ?? removeDigestOf({ onlyThisTry, meme, tries });
  const named = activeMark?.target ?? target;
  return {
    ok: true,
    plan: {
      target: named,
      meme,
      onlyThisTry,
      tries,
      activeMark,
      unfinishedCopies:
        activeMark?.unfinishedCopies ?? unfinishedCopiesOf(tries),
      fingerprint: yes,
      yesCommand: removeYesCommand(named, onlyThisTry, yes),
      alreadyComplete:
        activeMark === null && tries.every((entry) => entry.kind === "left"),
      privateFolder: folder.path,
      warnings: warningsFor(
        tries,
        folder.warnings,
        onlyThisTry ? [] : leftRunsText(allMemeRuns, scope.runs),
      ),
    },
  };
}
