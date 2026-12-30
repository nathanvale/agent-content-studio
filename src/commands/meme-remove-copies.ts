import { ArtifactKey } from "../artifact/rules.ts";
import type { RunKey } from "../artifact/rules.ts";
import type { MemeImageRecord } from "../catalogue/artifact-record.ts";
import type { ArtifactRecord, Catalogue } from "../catalogue/catalogue.ts";
import type { MemeRemovePlan } from "../catalogue/run-record.ts";
import { memeKeepPlan } from "./meme-final.ts";
import type { CauseRefused } from "./preflight.ts";

export type DriveCopyPlan = {
  readonly contentHash: string;
  readonly place?: string;
  readonly keepFolder?: string;
  readonly finished: boolean;
  readonly sharedWith: string | null;
};

export function keepHashForRemove(copy: DriveCopyPlan | null): string | null {
  return copy === null || copy.sharedWith !== null ? null : copy.contentHash;
}

export function otherArtifactNames(
  names: readonly string[],
  scope: readonly RunKey[],
): readonly string[] {
  const own = new Set(scope.map((run) => ArtifactKey.forRun(run).text));
  return names
    .filter((name) => name.endsWith(".json") && !name.startsWith("."))
    .map((name) => name.slice(0, -".json".length))
    .filter((name) => !own.has(name));
}

function copyHashOf(
  catalogue: Catalogue,
  artifact: ArtifactRecord,
): string | null {
  if (artifact.kept !== null) return artifact.kept.contentHash;
  if (artifact.kind !== "meme-image") return null;
  const planned = memeKeepPlan(catalogue, artifact);
  return planned.ok ? planned.copy.contentHash : null;
}

function sharedCopyOwner(
  catalogue: Catalogue,
  contentHash: string,
  others: readonly string[],
):
  | { readonly ok: true; readonly owner: string | null }
  | CauseRefused<"DOMAIN_STATE_UNREADABLE"> {
  for (const name of others) {
    const key = ArtifactKey.parse(name);
    if (!key.ok) continue;
    const other = catalogue.artifact(key.value);
    if (other.kind === "unreadable")
      return {
        ok: false,
        causeCode: "DOMAIN_STATE_UNREADABLE",
        message: `${other.reason}. It may share this Drive copy, so nothing was removed. Repair that record, then run the command again.`,
      };
    if (
      other.kind === "found" &&
      copyHashOf(catalogue, other.value) === contentHash
    )
      return { ok: true, owner: name };
  }
  return { ok: true, owner: null };
}

function unfinishedHashFor(
  catalogue: Catalogue,
  artifact: MemeImageRecord,
  run: RunKey,
  mark: MemeRemovePlan | null,
): string | null | undefined {
  if (mark !== null)
    return mark.unfinishedCopies.find((copy) => copy.run.text === run.text)
      ?.contentHash;
  const planned = memeKeepPlan(catalogue, artifact);
  return planned.ok ? planned.copy.contentHash : null;
}

type DriveCopyFound =
  | {
      readonly ok: true;
      readonly copy: DriveCopyPlan | null;
      readonly warning: string | null;
    }
  | CauseRefused<"DOMAIN_STATE_UNREADABLE">;

function copyAt(
  catalogue: Catalogue,
  saved: Pick<DriveCopyPlan, "contentHash" | "place" | "finished">,
  others: readonly string[],
  placeNeeded: boolean,
): DriveCopyFound {
  const place = catalogue.keepPlace(saved.contentHash);
  if (place.kind === "unreadable")
    return {
      ok: false,
      causeCode: "DOMAIN_STATE_UNREADABLE",
      message: place.reason,
    };
  if (place.kind === "missing" && placeNeeded)
    return { ok: true, copy: null, warning: null };
  const shared = sharedCopyOwner(catalogue, saved.contentHash, others);
  if (!shared.ok) return shared;
  return {
    ok: true,
    copy: {
      ...saved,
      ...(place.kind === "found" ? { keepFolder: place.value.folder } : {}),
      sharedWith: shared.owner,
    },
    warning: null,
  };
}

export function driveCopyFor(
  catalogue: Catalogue,
  run: RunKey,
  artifact: MemeImageRecord | null,
  mark: MemeRemovePlan | null,
  others: readonly string[],
): DriveCopyFound {
  if (artifact === null) return { ok: true, copy: null, warning: null };
  if (artifact.kept !== null) {
    const { contentHash, place } = artifact.kept;
    const saved = {
      contentHash,
      ...(place === undefined ? {} : { place }),
      finished: true,
    };
    return copyAt(catalogue, saved, others, false);
  }
  const contentHash = unfinishedHashFor(catalogue, artifact, run, mark);
  if (contentHash === undefined) return { ok: true, copy: null, warning: null };
  if (contentHash === null)
    return {
      ok: true,
      copy: null,
      warning: `An unfinished Drive copy for ${run.text} could not be looked for because local files are missing or changed.`,
    };
  const saved = { contentHash, finished: false };
  return copyAt(catalogue, saved, others, mark === null);
}
