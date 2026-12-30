import { describe, expect, test } from "bun:test";
import { existsSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ArtifactKey } from "../src/artifact/rules.ts";
import { Catalogue } from "../src/catalogue/catalogue.ts";
import { DriveKeep } from "../src/drive/keep.ts";
import { keepCheckEntriesOf, keepCopyFor } from "../src/keep/rules.ts";
import { fieldOf } from "../src/pack/rules.ts";
import { RecordedDrive, keepFolder } from "./support/fakes/drive.ts";
import {
  listIn,
  planMeme,
  planPromoteMeme,
  setTestSpendingCap,
  stringListIn,
  textIn,
} from "./support/meme.ts";
import { makePreview, skeleton } from "./support/skeleton.ts";

const madeUpAccount = "made-up@example.com";

function driveKeep(drive: RecordedDrive, folder = keepFolder): DriveKeep {
  return new DriveKeep({
    folder,
    account: { ok: true, value: madeUpAccount },
    gog: drive.gog,
    write: drive.write,
    stage: drive.stage,
  });
}

function addDriveFolder(drive: RecordedDrive, id: string): void {
  drive.entries.set(id, {
    id,
    name: id,
    parent: "root",
    folder: true,
    md5: undefined,
    canAddChildren: true,
  });
}

function studioWithFolder(drive: () => RecordedDrive, folder: () => string) {
  return skeleton({
    keepAdapter: () => ({
      kind: "client",
      module: "test-drive",
      settings: () => [],
      make: () => ({ ok: true, value: driveKeep(drive(), folder()) }),
    }),
  });
}

async function createMemePreview(studio: ReturnType<typeof skeleton>) {
  await setTestSpendingCap(studio.stateRoot);
  const { run, yes } = await planMeme(studio, {
    caption: "Folder pin",
    scene: "A folder pinned to one shelf",
    size: "1024x1024",
  });
  expect(await studio.run(yes)).toMatchObject({
    causeCode: "SUCCESS_COMPLETED",
  });
  const key = `art-${run}`;
  const plan = await planPromoteMeme(studio, key);
  return { key, hash: plan.fingerprint, yes: plan.yes };
}

function liveBagsNamed(drive: RecordedDrive, hash: string) {
  return [...drive.entries.values()].filter(
    (entry) => entry.folder && entry.name === hash && entry.trashed !== true,
  );
}

function refusalOf(pending: Promise<unknown>): Promise<string> {
  return pending.then(
    () => "no refusal",
    (error: unknown) =>
      error instanceof Error ? error.message : String(error),
  );
}

async function stripSavedPlace(
  catalogue: Catalogue,
  rawKey: string,
): Promise<{ readonly place: string; readonly contentHash: string }> {
  const parsed = ArtifactKey.parse(rawKey);
  if (!parsed.ok) throw new Error(parsed.cause);
  const loaded = catalogue.artifact(parsed.value);
  if (loaded.kind !== "found" || loaded.value.kept === null)
    throw new Error(`Expected final kept record for ${rawKey}`);
  const place = loaded.value.kept.place ?? "";
  const contentHash = loaded.value.kept.contentHash;
  await catalogue.writeArtifact({
    ...loaded.value,
    kept: { name: loaded.value.kept.name, contentHash },
  });
  return { place, contentHash };
}

describe("review findings 1 through 5 and 7", () => {
  test("1: pinned lost folder refusal names the pin and escape hatch, second way out works, and ready refuses binned folder", async () => {
    const binnedDrive = new RecordedDrive();
    const keepEntry = binnedDrive.entries.get(keepFolder);
    if (keepEntry !== undefined) keepEntry.trashed = true;
    const readyBinned = await driveKeep(binnedDrive).ready();
    expect(readyBinned.kind).toBe("refused");
    if (readyBinned.kind === "refused") {
      expect(readyBinned.cause).toMatch(/bin/i);
    }
    const fieldsArg =
      binnedDrive.calls[0]?.[binnedDrive.calls[0].indexOf("--fields") + 1];
    expect(fieldsArg).toContain("trashed");

    const drive = new RecordedDrive();
    let activeFolder = keepFolder;
    const studio = studioWithFolder(
      () => drive,
      () => activeFolder,
    );
    try {
      const meme = await createMemePreview(studio);
      const catalogue = new Catalogue(join(studio.stateRoot, "catalogue"));
      await catalogue.createKeepPlace({
        contentHash: meme.hash,
        folder: keepFolder,
      });

      drive.entries.delete(keepFolder);
      addDriveFolder(drive, "folder-B");
      activeFolder = "folder-B";

      const refused = await studio.run(meme.yes);
      expect(refused).toMatchObject({ causeCode: "DOMAIN_KEEP_REFUSED" });
      expect(refused.message).toContain(keepFolder);
      expect(refused.message).toContain(meme.hash);
      expect(refused.message).toContain(
        `catalogue/keep-places/${meme.hash}.json`,
      );
      expect(refused.message).toMatch(/changing.*keep-folder|does not move/i);
      expect(refused.message).not.toContain("Set the keep-folder Setting");

      const pinPath = join(
        studio.stateRoot,
        "catalogue",
        "keep-places",
        `${meme.hash}.json`,
      );
      expect(existsSync(pinPath)).toBe(true);
      renameSync(pinPath, `${pinPath}.aside`);

      const recovered = await studio.run(meme.yes);
      expect(recovered).toMatchObject({ causeCode: "SUCCESS_COMPLETED" });
      const bags = liveBagsNamed(drive, meme.hash);
      expect(bags.length).toBe(1);
      expect(bags[0]?.parent).toBe("folder-B");
    } finally {
      rmSync(studio.home, { recursive: true });
    }
  });

  test("2: failed write during keep record advises fresh keep check and fresh check then record finishes the rest", async () => {
    const drive = new RecordedDrive();
    const studio = skeleton({ keepPort: driveKeep(drive) });
    try {
      const keys: string[] = [];
      for (const suffix of ["a", "b", "c"]) {
        const key = await makePreview(studio, `run-half-${suffix}`);
        keys.push(key);
        expect(await studio.run(["artifact", "promote", key])).toMatchObject({
          causeCode: "SUCCESS_COMPLETED",
        });
      }
      const catalogue = new Catalogue(join(studio.stateRoot, "catalogue"));
      for (const key of keys) await stripSavedPlace(catalogue, key);

      const firstCheck = await studio.run(["keep", "check"]);
      const firstYes = stringListIn(firstCheck.data, "yesCommand");

      const originalWrite = Object.getOwnPropertyDescriptor(
        Catalogue.prototype,
        "writeArtifact",
      );
      const originalFn: unknown = originalWrite?.value;
      let writes = 0;
      Catalogue.prototype.writeArtifact = function (record) {
        writes += 1;
        if (writes === 2) return Promise.reject(new Error("ENOSPC made up"));
        if (typeof originalFn === "function")
          return Promise.resolve(
            Reflect.apply(originalFn, this, [record]),
          ).then(() => undefined);
        return Promise.resolve();
      };
      let half: Awaited<ReturnType<typeof studio.run>>;
      try {
        half = await studio.run([...firstYes]);
      } finally {
        if (originalWrite !== undefined)
          Object.defineProperty(
            Catalogue.prototype,
            "writeArtifact",
            originalWrite,
          );
      }
      expect(half.causeCode).toBe("DOMAIN_CHANGE_UNCONFIRMED");
      expect(half.message).toContain("keep check");
      expect(half.message).not.toContain(firstYes.join(" "));
      expect(half.repairAction).toContain("keep check");
      expect(half.repairAction).not.toContain("--yes <fingerprint>");

      const secondCheck = await studio.run(["keep", "check"]);
      expect(secondCheck).toMatchObject({ causeCode: "SUCCESS_UNCHANGED" });
      const secondYes = stringListIn(secondCheck.data, "yesCommand");
      expect(secondYes).not.toEqual(firstYes);

      const finished = await studio.run([...secondYes]);
      expect(finished).toMatchObject({ causeCode: "SUCCESS_COMPLETED" });

      const finalCheck = await studio.run(["keep", "check"]);
      expect(finalCheck).toMatchObject({ causeCode: "SUCCESS_UNCHANGED" });
      expect(listIn(finalCheck.data, "toRecord")).toEqual([]);
    } finally {
      rmSync(studio.home, { recursive: true });
    }
  });

  test("3: put finishes in the single live unfinished folder anywhere in Drive and refuses multiple live folders", async () => {
    const directDrive = new RecordedDrive({ rateLimitUploads: [2] });
    const directCopy = keepCopyFor({
      kind: "audio-overview",
      artifact: "art-resume-anywhere",
      bytes: new Uint8Array([7, 8, 9]),
      sourceText: "resume",
      provenance: {},
    });
    expect(await refusalOf(driveKeep(directDrive).put(directCopy))).toMatch(
      /rate limited/i,
    );
    const [startedBag] = liveBagsNamed(directDrive, directCopy.contentHash);
    expect(startedBag).toBeDefined();
    addDriveFolder(directDrive, "moved-elsewhere");
    if (startedBag !== undefined) startedBag.parent = "moved-elsewhere";
    addDriveFolder(directDrive, "new-setting-folder");

    const resumed = await driveKeep(directDrive, "new-setting-folder").put(
      directCopy,
    );
    expect(resumed.place).toBe(startedBag?.id ?? "");
    const liveAfter = liveBagsNamed(directDrive, directCopy.contentHash);
    expect(liveAfter.length).toBe(1);
    expect(liveAfter[0]?.id).toBe(startedBag?.id);

    const dupDrive = new RecordedDrive();
    const copy = keepCopyFor({
      kind: "audio-overview",
      artifact: "art-dup-live",
      bytes: new Uint8Array([1, 2, 3]),
      sourceText: "dup",
      provenance: {},
    });
    dupDrive.entries.set("live-1", {
      id: "live-1",
      name: copy.contentHash,
      parent: keepFolder,
      folder: true,
      md5: undefined,
    });
    dupDrive.entries.set("live-2", {
      id: "live-2",
      name: copy.contentHash,
      parent: "other",
      folder: true,
      md5: undefined,
    });
    const writesBefore = dupDrive.writes.length;
    expect(await refusalOf(driveKeep(dupDrive).put(copy))).toMatch(
      /2 live Keep copies/,
    );
    expect(dupDrive.writes.length).toBe(writesBefore);
  });

  test("4: two folders in bin: find and put refuse when any holds manifest; check answers with the one finished binned folder or not-checked when several are finished", async () => {
    const drive = new RecordedDrive();
    const copy = keepCopyFor({
      kind: "audio-overview",
      artifact: "art-two-bin",
      bytes: new Uint8Array([4, 5, 6]),
      sourceText: "binned",
      provenance: {},
    });
    drive.entries.set("stray-bin", {
      id: "stray-bin",
      name: copy.contentHash,
      parent: "somewhere",
      folder: true,
      md5: undefined,
      trashed: true,
    });
    const kept = await driveKeep(drive).put(copy);
    const realBag = drive.entries.get(kept.place);
    if (realBag !== undefined) realBag.trashed = true;

    const checked = await driveKeep(drive).check({
      contentHash: copy.contentHash,
      entries: keepCheckEntriesOf(copy),
    });
    expect(checked).toEqual({
      kind: "in-bin",
      place: kept.place,
      paths: [],
    });

    const writesBefore = drive.writes.length;
    expect(await refusalOf(driveKeep(drive).find(copy))).toMatch(/bin/i);
    expect(await refusalOf(driveKeep(drive).put(copy))).toMatch(/bin/i);
    expect(drive.writes.length).toBe(writesBefore);

    drive.entries.set("second-finished-manifest", {
      id: "second-finished-manifest",
      name: "manifest-sha256.txt",
      parent: "stray-bin",
      folder: false,
      md5: "a".repeat(32),
      trashed: true,
    });
    const twoFinished = await driveKeep(drive).check({
      contentHash: copy.contentHash,
      entries: keepCheckEntriesOf(copy),
    });
    expect(twoFinished.kind).toBe("not-checked");
    if (twoFinished.kind === "not-checked") {
      expect(twoFinished.cause).toMatch(/2.*bin/i);
    }
  });

  test("5: keep record offers only valid copies; message counts non-valid found copies as not offered", async () => {
    const drive = new RecordedDrive();
    const studio = skeleton({ keepPort: driveKeep(drive) });
    try {
      const key = await makePreview(studio, "run-p5");
      expect(await studio.run(["artifact", "promote", key])).toMatchObject({
        causeCode: "SUCCESS_COMPLETED",
      });
      const catalogue = new Catalogue(join(studio.stateRoot, "catalogue"));
      const { place: bagId } = await stripSavedPlace(catalogue, key);

      const bag = drive.entries.get(bagId);
      if (bag !== undefined) bag.trashed = true;

      const checked = await studio.run(["keep", "check"]);
      expect(checked).toMatchObject({ causeCode: "SUCCESS_UNCHANGED" });
      expect(listIn(checked.data, "toRecord")).toEqual([]);
      expect(fieldOf(checked.data, "yesCommand")).toBeNull();
      expect(checked.message).toMatch(/not offered/i);
    } finally {
      rmSync(studio.home, { recursive: true });
    }
  });

  test("7: keep check succeeds with not-checked row when Drive answered with duplicate live folders or no checksum", async () => {
    const drive = new RecordedDrive();
    const studio = skeleton({ keepPort: driveKeep(drive) });
    try {
      const key = await makePreview(studio, "run-p6");
      expect(await studio.run(["artifact", "promote", key])).toMatchObject({
        causeCode: "SUCCESS_COMPLETED",
      });
      const catalogue = new Catalogue(join(studio.stateRoot, "catalogue"));
      const { contentHash } = await stripSavedPlace(catalogue, key);

      drive.entries.set("dup-live", {
        id: "dup-live",
        name: contentHash,
        parent: "other-folder",
        folder: true,
        md5: undefined,
      });

      const checked = await studio.run(["keep", "check"]);
      expect(checked).toMatchObject({ causeCode: "SUCCESS_UNCHANGED" });
      const entries = listIn(checked.data, "entries");
      expect(entries.length).toBe(1);
      expect(textIn(entries[0], "artifact")).toBe(key);
      expect(textIn(entries[0], "state")).toBe("not-checked");
    } finally {
      rmSync(studio.home, { recursive: true });
    }
  });
});
