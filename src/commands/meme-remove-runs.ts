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
  RemoveMarker,
  RunRecord,
} from "../catalogue/run-record.ts";
import { handedInPathFor } from "../handed-in/image-studio.ts";
import { sha256Of } from "../keep/rules.ts";
import { listReactionPaths } from "../reaction/remove.ts";
import { memeKeepPlan } from "./meme-final.ts";
import { memeRunFrom } from "./meme-flags.ts";
import { formatRemoveCommand, removeYesCommand } from "./meme-remove-text.ts";
import { listMemeRunNames } from "./meme-state.ts";
import type { CauseRefused } from "./preflight.ts";
import type { Wiring } from "./wiring.ts";

type DriveCopyPlan = {
  readonly contentHash: string;
  readonly place?: string;
  readonly keepFolder?: string;
  readonly finished: boolean;
};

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
};

export type RemoveTryPlan = ActiveTryPlan | LeftTryPlan;

export type RemoveRunsPlan = {
  readonly target: RunKey;
  readonly meme: RunKey;
  readonly onlyThisTry: boolean;
  readonly tries: readonly RemoveTryPlan[];
  readonly activeMark: RemoveMarker | null;
  readonly fingerprint: string;
  readonly yesCommand: readonly string[];
  readonly alreadyComplete: boolean;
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
            driveCopy:
              entry.driveCopy === null
                ? null
                : {
                    contentHash: entry.driveCopy.contentHash,
                    place: entry.driveCopy.place ?? null,
                    keepFolder: entry.driveCopy.keepFolder ?? null,
                    finished: entry.driveCopy.finished,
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

function driveCopyFor(
  catalogue: Catalogue,
  run: RunKey,
  artifact: MemeImageRecord | null,
):
  | {
      readonly ok: true;
      readonly copy: DriveCopyPlan | null;
      readonly warning: string | null;
    }
  | CauseRefused<"DOMAIN_STATE_UNREADABLE"> {
  if (artifact === null) return { ok: true, copy: null, warning: null };
  if (artifact.kept !== null) {
    const place = catalogue.keepPlace(artifact.kept.contentHash);
    if (place.kind === "unreadable")
      return {
        ok: false,
        causeCode: "DOMAIN_STATE_UNREADABLE",
        message: place.reason,
      };
    return {
      ok: true,
      copy: {
        contentHash: artifact.kept.contentHash,
        ...(artifact.kept.place === undefined
          ? {}
          : { place: artifact.kept.place }),
        ...(place.kind === "found" ? { keepFolder: place.value.folder } : {}),
        finished: true,
      },
      warning: null,
    };
  }
  const planned = memeKeepPlan(catalogue, artifact);
  if (!planned.ok)
    return {
      ok: true,
      copy: null,
      warning: `An unfinished Drive copy for ${run.text} could not be looked for because local files are missing or changed.`,
    };
  const place = catalogue.keepPlace(planned.copy.contentHash);
  if (place.kind === "unreadable")
    return {
      ok: false,
      causeCode: "DOMAIN_STATE_UNREADABLE",
      message: place.reason,
    };
  if (place.kind === "missing") return { ok: true, copy: null, warning: null };
  return {
    ok: true,
    copy: {
      contentHash: planned.copy.contentHash,
      keepFolder: place.value.folder,
      finished: false,
    },
    warning: null,
  };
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

function inspectActiveTry(
  wiring: Wiring,
  catalogue: Catalogue,
  run: RunKey,
  number: number,
  record: ActiveRunRecord,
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
  const drive = driveCopyFor(catalogue, run, artifact);
  if (!drive.ok) return drive;
  const reactions = listReactionPaths(wiring.privateFolder, key);
  if (!reactions.ok)
    return {
      ok: false,
      causeCode: "DOMAIN_STATE_UNREADABLE",
      message: reactions.reason,
    };
  const refCount = artifact?.provenance.references.length ?? 0;
  const stateFiles = existingPathsFor(
    catalogue.root,
    stateCandidatesFor(
      catalogue,
      key,
      refCount,
      drive.copy?.contentHash ?? null,
    ),
  );
  if (!stateFiles.ok) return stateFiles;
  const artPath = catalogue.artifactPath(key);
  const artCheck = checkCataloguePath(catalogue.root, artPath);
  if (artCheck.kind === "refused")
    return {
      ok: false,
      causeCode: "DOMAIN_STATE_UNREADABLE",
      message: artCheck.reason,
    };
  const handedInPath =
    record.imageStudio.kind === "hand-in" &&
    wiring.ports.imageStudio.kind === "ready" &&
    wiring.ports.imageStudio.port.capabilities.kind === "hand-in"
      ? handedInPathFor(wiring.ports.imageStudio.port.capabilities.folder, run)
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
      stateFilePaths: stateFiles.paths,
      artifactPath: artCheck.kind === "present" ? artPath : null,
      runPath: catalogue.runPath(run),
      handedInPath,
    },
  };
}

function findMemeMark(
  catalogue: Catalogue,
  allRuns: readonly RunKey[],
):
  | { readonly ok: true; readonly mark: RemoveMarker | null }
  | CauseRefused<"DOMAIN_STATE_UNREADABLE"> {
  for (const candidate of allRuns) {
    const loaded = catalogue.run(candidate);
    if (loaded.kind === "unreadable")
      return {
        ok: false,
        causeCode: "DOMAIN_STATE_UNREADABLE",
        message: loaded.reason,
      };
    if (
      loaded.kind === "found" &&
      loaded.value.kind === "active" &&
      loaded.value.removeMark !== undefined
    )
      return { ok: true, mark: loaded.value.removeMark };
  }
  return { ok: true, mark: null };
}

function sameRunSet(
  left: readonly RunKey[],
  right: readonly RunKey[],
): boolean {
  if (left.length !== right.length) return false;
  const set = new Set(left.map((entry) => entry.text));
  return right.every((entry) => set.has(entry.text));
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
  if (job.kind === "found")
    return {
      ok: false,
      causeCode: "DOMAIN_RUN_USED",
      message: `Only memes can be removed; ${run.text} belongs to an audio Artifact.`,
    };
  return null;
}

function scopeOf(
  mark: RemoveMarker | null,
  target: RunKey,
  requestedRuns: readonly RunKey[],
  onlyThisTry: boolean,
):
  | {
      readonly ok: true;
      readonly runs: readonly RunKey[];
      readonly activeMark: RemoveMarker | null;
    }
  | CauseRefused<"DOMAIN_RUN_USED"> {
  if (mark === null) return { ok: true, runs: requestedRuns, activeMark: null };
  const coversTarget = mark.runs.some((entry) => entry.text === target.text);
  if (
    coversTarget &&
    mark.onlyThisTry === onlyThisTry &&
    sameRunSet(mark.runs, requestedRuns)
  )
    return { ok: true, runs: mark.runs, activeMark: mark };
  if (coversTarget || !onlyThisTry)
    return {
      ok: false,
      causeCode: "DOMAIN_RUN_USED",
      message: `A removal is already in progress for ${mark.target.text}. Finish it first with: ${formatRemoveCommand(mark)}`,
    };
  return { ok: true, runs: requestedRuns, activeMark: null };
}

function inspectTry(
  wiring: Wiring,
  catalogue: Catalogue,
  run: RunKey,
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
  const { number } = parseMemeRun(run);
  if (record.kind === "active")
    return inspectActiveTry(wiring, catalogue, run, number, record);
  const runPath = catalogue.runPath(run);
  return { ok: true, plan: { kind: "left", run, number, record, runPath } };
}

export async function inspectRemoveRuns(
  wiring: Wiring,
  catalogue: Catalogue,
  rawTarget: string,
  onlyThisTry: boolean,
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
  const marked = findMemeMark(catalogue, allMemeRuns);
  if (!marked.ok) return marked;
  const scope = scopeOf(
    marked.mark,
    target,
    onlyThisTry ? [target] : allMemeRuns,
    onlyThisTry,
  );
  if (!scope.ok) return scope;
  const { activeMark } = scope;
  const tries: RemoveTryPlan[] = [];
  for (const run of scope.runs) {
    const inspected = inspectTry(wiring, catalogue, run);
    if (!inspected.ok) return inspected;
    tries.push(inspected.plan);
  }
  const { yes, ...command } = activeMark ?? {
    yes: removeDigestOf({ onlyThisTry, meme, tries }),
    target,
    onlyThisTry,
  };
  return {
    ok: true,
    plan: {
      target: command.target,
      meme,
      onlyThisTry: command.onlyThisTry,
      tries,
      activeMark,
      fingerprint: yes,
      yesCommand: removeYesCommand(command.target, command.onlyThisTry, yes),
      alreadyComplete:
        activeMark === null && tries.every((entry) => entry.kind === "left"),
      warnings: tries.flatMap((entry) =>
        entry.kind === "active" && entry.driveWarning !== null
          ? [entry.driveWarning]
          : [],
      ),
    },
  };
}
