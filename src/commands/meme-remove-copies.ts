import type { RunKey } from "../artifact/rules.ts";
import type { MemeImageRecord } from "../catalogue/artifact-record.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import type { MemeRemovePlan } from "../catalogue/run-record.ts";
import { memeKeepPlan } from "./meme-final.ts";
import type { CauseRefused } from "./preflight.ts";

export type DriveCopyPlan = {
  readonly contentHash: string;
  readonly place?: string;
  readonly keepFolder?: string;
  readonly finished: boolean;
};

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

export function driveCopyFor(
  catalogue: Catalogue,
  run: RunKey,
  artifact: MemeImageRecord | null,
  mark: MemeRemovePlan | null,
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
  const remembered = unfinishedHashFor(catalogue, artifact, run, mark);
  if (remembered === undefined) return { ok: true, copy: null, warning: null };
  if (remembered === null)
    return {
      ok: true,
      copy: null,
      warning: `An unfinished Drive copy for ${run.text} could not be looked for because local files are missing or changed.`,
    };
  const place = catalogue.keepPlace(remembered);
  if (place.kind === "unreadable")
    return {
      ok: false,
      causeCode: "DOMAIN_STATE_UNREADABLE",
      message: place.reason,
    };
  if (place.kind === "missing" && mark === null)
    return { ok: true, copy: null, warning: null };
  return {
    ok: true,
    copy: {
      contentHash: remembered,
      ...(place.kind === "found" ? { keepFolder: place.value.folder } : {}),
      finished: false,
    },
    warning: null,
  };
}
