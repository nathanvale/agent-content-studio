import { ArtifactKey } from "../artifact/rules.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import {
  checkCataloguePath,
  isPartialPathOf,
  listPartialPathsFor,
} from "../catalogue/remove.ts";
import { listReactionPaths } from "../reaction/remove.ts";
import { keepHashForRemove } from "./meme-remove-copies.ts";
import { stateCandidatesFor } from "./meme-remove-runs.ts";
import type { ActiveTryPlan } from "./meme-remove-runs.ts";
import {
  handedInPlaceOf,
  type LeftPlaceItem,
  type RemovePlaceItem,
} from "./meme-remove-text.ts";

type Stopped = {
  readonly catalogue: Catalogue;
  readonly privateFolder: string | null;
  readonly tries: readonly ActiveTryPlan[];
  readonly doneRuns: ReadonlySet<string>;
  readonly removed: readonly RemovePlaceItem[];
  readonly left: readonly LeftPlaceItem[];
  readonly studioDone: boolean;
};

function partialsStill(
  root: string,
  path: string,
  planned: readonly string[],
): readonly string[] {
  const listed = listPartialPathsFor(root, path);
  return listed.ok
    ? listed.paths
    : planned.filter((entry) => isPartialPathOf(path, entry));
}

function stateStill(root: string, path: string, planned: readonly string[]) {
  const main = checkCataloguePath(root, path);
  const isThere =
    main.kind === "present" ||
    (main.kind === "refused" && planned.includes(path));
  return [...(isThere ? [path] : []), ...partialsStill(root, path, planned)];
}

function reactionsStill(stopped: Stopped, entry: ActiveTryPlan) {
  const listed = listReactionPaths(
    stopped.privateFolder,
    ArtifactKey.forRun(entry.run),
  );
  if (listed.ok) return listed.entries.map((item) => item.path);
  const removed = new Set(stopped.removed.map((item) => item.path));
  return entry.reactionPaths.filter((path) => !removed.has(path));
}

function copiesStill(
  stopped: Stopped,
  entry: ActiveTryPlan,
): readonly LeftPlaceItem[] {
  const run = entry.run.text;
  const hasLeft = (place: string) =>
    stopped.removed.some((item) => item.place === place && item.run === run);
  const items: LeftPlaceItem[] = [];
  const contentHash = keepHashForRemove(entry.driveCopy);
  if (contentHash !== null && !hasLeft("drive"))
    items.push({
      place: "drive",
      run,
      path: contentHash,
      detail: `Drive copy for ${run}`,
    });
  const { handedInPath } = entry;
  if (entry.record.imageStudio.kind === "hand-in") {
    if (
      handedInPath !== null &&
      !stopped.left.some((item) => item.path === handedInPath)
    )
      items.push(handedInPlaceOf(run, handedInPath));
  } else if (!stopped.studioDone && !hasLeft("image-studio"))
    items.push({
      place: "image-studio",
      run,
      detail: `Any image Studio Run folder for ${run}`,
    });
  return items;
}

function filesStill(
  stopped: Stopped,
  entry: ActiveTryPlan,
): readonly LeftPlaceItem[] {
  const { root } = stopped.catalogue;
  const run = entry.run.text;
  const key = ArtifactKey.forRun(entry.run);
  const itemsAt = (place: string, detail: string, paths: readonly string[]) =>
    paths.map((path) => ({ place, run, path, detail }));
  const state = stateCandidatesFor(
    stopped.catalogue,
    key,
    entry.artifact?.provenance.references.length ?? 0,
    keepHashForRemove(entry.driveCopy),
  ).flatMap((path) => stateStill(root, path, entry.stateFilePaths));
  const record = stateStill(
    root,
    stopped.catalogue.artifactPath(key),
    entry.artifactPath === null ? [] : [entry.artifactPath],
  );
  return [
    ...itemsAt("reactions", "Reaction note", reactionsStill(stopped, entry)),
    ...itemsAt("user-state", "User state file", state),
    ...itemsAt("artifact-record", "Artifact record", record),
    ...itemsAt(
      "run-record",
      "Part-written Run record",
      partialsStill(root, entry.runPath, entry.stateFilePaths),
    ),
  ];
}

export function leftPlaces(stopped: Stopped): readonly LeftPlaceItem[] {
  return stopped.tries
    .filter((entry) => !stopped.doneRuns.has(entry.run.text))
    .flatMap((entry) => [
      ...copiesStill(stopped, entry),
      ...filesStill(stopped, entry),
      {
        place: "run-record",
        run: entry.run.text,
        path: entry.runPath,
        detail: "Run record still active (removal not finished)",
      },
    ]);
}
