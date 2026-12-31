import type {
  ArtifactRecord,
  AudioOverviewRecord,
} from "../catalogue/artifact-record.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import { sourceFromBytes } from "../catalogue/source.ts";
import { keepCheckEntriesOf, keepCopyFor, sha256Of } from "../keep/rules.ts";
import type { KeepCheckEntry, KeepCopy } from "../keep/rules.ts";
import { infographicKeepPlan } from "./infographic-final.ts";
import { memeKeepPlan } from "./meme-final.ts";

type ExpectedCopy =
  | {
      readonly ok: true;
      readonly copy: KeepCopy;
      readonly entries: readonly KeepCheckEntry[];
    }
  | { readonly ok: false; readonly cause: string; readonly repair: string };

const restoreLocalRepair =
  "Restore the local files in user state, then run keep check again.";

function audioExpectedCopy(
  catalogue: Catalogue,
  record: AudioOverviewRecord,
): ExpectedCopy {
  const { key, provenance } = record;
  const audio = catalogue.readBytes(catalogue.audioPath(key, "final"));
  if (audio.kind !== "read")
    return {
      ok: false,
      cause:
        audio.kind === "missing"
          ? `The final audio of ${key.text} is missing from user state`
          : `The final audio of ${key.text} is unreadable: ${audio.reason}`,
      repair: restoreLocalRepair,
    };
  if (sha256Of(audio.bytes) !== record.audioSha256)
    return {
      ok: false,
      cause: `The final audio of ${key.text} changed after it was saved`,
      repair: restoreLocalRepair,
    };
  const snapshot = catalogue.readBytes(catalogue.sourcePath(key));
  if (snapshot.kind !== "read")
    return {
      ok: false,
      cause:
        snapshot.kind === "missing"
          ? `The Source snapshot of ${key.text} is missing from user state`
          : `The Source snapshot of ${key.text} is unreadable: ${snapshot.reason}`,
      repair: restoreLocalRepair,
    };
  const source = sourceFromBytes(provenance.sourceName, snapshot.bytes);
  if (!source.ok || source.value.sha256 !== provenance.sourceSha256)
    return {
      ok: false,
      cause: `The Source snapshot of ${key.text} cannot be read or changed after it was saved`,
      repair: restoreLocalRepair,
    };
  const copy = keepCopyFor({
    kind: record.kind,
    artifact: key.text,
    bytes: audio.bytes,
    sourceText: source.value.text,
    provenance,
  });
  return { ok: true, copy, entries: keepCheckEntriesOf(copy) };
}

function pictureExpectedCopy(
  planned:
    | { readonly ok: true; readonly copy: KeepCopy }
    | { readonly ok: false; readonly message: string },
): ExpectedCopy {
  return planned.ok
    ? {
        ok: true,
        copy: planned.copy,
        entries: keepCheckEntriesOf(planned.copy),
      }
    : { ok: false, cause: planned.message, repair: restoreLocalRepair };
}

export function expectedCopyFor(
  catalogue: Catalogue,
  record: ArtifactRecord,
): ExpectedCopy {
  if (record.stage !== "final" || record.kept === null)
    return {
      ok: false,
      cause: `${record.key.text} has no recorded Keep copy to check against`,
      repair: restoreLocalRepair,
    };
  let rebuilt: ExpectedCopy;
  switch (record.kind) {
    case "audio-overview":
      rebuilt = audioExpectedCopy(catalogue, record);
      break;
    case "infographic":
      rebuilt = pictureExpectedCopy(infographicKeepPlan(catalogue, record));
      break;
    case "meme-image":
      rebuilt = pictureExpectedCopy(memeKeepPlan(catalogue, record));
      break;
    default: {
      const unhandled: never = record;
      return unhandled;
    }
  }
  if (!rebuilt.ok) return rebuilt;
  if (rebuilt.copy.contentHash !== record.kept.contentHash)
    return {
      ok: false,
      cause: `The rebuilt Keep copy hash for ${record.key.text} (${rebuilt.copy.contentHash}) does not match the recorded hash (${record.kept.contentHash})`,
      repair: restoreLocalRepair,
    };
  return rebuilt;
}
