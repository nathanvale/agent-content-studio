import { expect } from "bun:test";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { ArtifactKey, type RunKey } from "../../src/artifact/rules.ts";
import type { Catalogue } from "../../src/catalogue/catalogue.ts";
import { memeKeepPlan } from "../../src/commands/meme-final.ts";
import { keepFolder } from "./fakes/drive.ts";
import type { FakeKeep } from "./fakes/keep.ts";
import {
  planMeme,
  planPromoteMeme,
  setTestSpendingCap,
  textIn,
} from "./meme.ts";
import type { skeleton } from "./skeleton.ts";

type TestStudio = ReturnType<typeof skeleton>;

type TreeEntry = {
  readonly path: string;
  readonly bytes: Buffer | "SYMLINK";
};

function namesIn(folder: string): readonly string[] {
  try {
    return readdirSync(folder).toSorted();
  } catch (error) {
    if (Reflect.get(Object(error), "code") === "ENOENT") return [];
    throw error;
  }
}

function treeEntries(folder: string): readonly TreeEntry[] {
  return namesIn(folder).flatMap((name): readonly TreeEntry[] => {
    const path = join(folder, name);
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) return [{ path, bytes: "SYMLINK" }];
    if (stat.isDirectory()) return treeEntries(path);
    return stat.isFile()
      ? [{ path, bytes: Buffer.from(readFileSync(path)) }]
      : [];
  });
}

export function snapshotTree(root: string): ReadonlyMap<string, string> {
  return new Map(
    treeEntries(root).map(({ path, bytes }) => [
      relative(root, path),
      bytes === "SYMLINK" ? bytes : bytes.toString("hex"),
    ]),
  );
}

export function scanTreeForMarkers(
  roots: readonly string[],
  markers: readonly (string | Uint8Array)[],
): readonly string[] {
  const needles = markers
    .map((marker) => Buffer.from(marker))
    .filter((needle) => needle.length > 0);
  return roots
    .flatMap(treeEntries)
    .flatMap(({ path, bytes }) =>
      bytes === "SYMLINK"
        ? []
        : needles
            .filter((needle) => bytes.includes(needle))
            .map(
              (needle) =>
                `${path} contains ${needle.toString("hex").slice(0, 24)}`,
            ),
    );
}

export async function planRemove(
  studio: TestStudio,
  run: string,
  onlyThisTry = false,
) {
  const args = [
    "meme",
    "remove",
    "plan",
    run,
    ...(onlyThisTry ? ["--only-this-try"] : []),
  ];
  const res = await studio.run(args);
  expect(res.causeCode, res.message).toBe("SUCCESS_UNCHANGED");
  const yesRaw: unknown = Reflect.get(Object(res.data), "yesCommand");
  if (!Array.isArray(yesRaw)) throw new Error("Missing yesCommand");
  return {
    res,
    fingerprint: textIn(res.data, "fingerprint"),
    yes: yesRaw.map(String),
  };
}

export async function makeApprovedMeme(
  studio: TestStudio,
  options?: {
    readonly concept?: unknown;
    readonly extraFlags?: readonly string[];
    readonly askedBy?: string;
  },
): Promise<{ readonly run: string; readonly artifact: string }> {
  await setTestSpendingCap(studio.stateRoot);
  const planned = await planMeme(studio, options?.concept, options?.extraFlags);
  const makeArgs =
    options?.askedBy === undefined
      ? planned.yes
      : [...planned.yes, "--asked-by", options.askedBy];
  const made = await studio.run(makeArgs);
  expect(made.causeCode, made.message).toBe("SUCCESS_COMPLETED");
  const artifact = `art-${planned.run}`;
  const promoted = await planPromoteMeme(studio, artifact);
  const done = await studio.run(promoted.yes);
  expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
  return { run: planned.run, artifact };
}

export async function addReaction(
  studio: TestStudio,
  run: string,
  flags: readonly string[],
): Promise<void> {
  const planned = await studio.run(["meme", "reaction", "plan", run, ...flags]);
  expect(planned.causeCode, planned.message).toBe("SUCCESS_UNCHANGED");
  const yesRaw: unknown = Reflect.get(Object(planned.data), "yesCommand");
  if (!Array.isArray(yesRaw)) throw new Error("Missing reaction yesCommand");
  const written = await studio.run(yesRaw.map(String));
  expect(written.causeCode, written.message).toBe("SUCCESS_COMPLETED");
}

export async function addUnfinishedCopy(
  catalogue: Catalogue,
  keep: FakeKeep,
  run: RunKey,
): Promise<string> {
  const artifact = catalogue.artifact(ArtifactKey.forRun(run));
  if (artifact.kind !== "found" || artifact.value.kind !== "meme-image")
    throw new Error(`Run ${run.text} has no meme picture.`);
  const planned = memeKeepPlan(catalogue, artifact.value);
  if (!planned.ok) throw new Error("The Keep copy could not be built.");
  const { contentHash } = planned.copy;
  keep.addUnfinished(contentHash);
  await catalogue.createKeepPlace({ contentHash, folder: keepFolder });
  return contentHash;
}
