import { describe, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ArtifactKey } from "../src/artifact/rules.ts";
import { Catalogue } from "../src/catalogue/catalogue.ts";
import { expectedCopyFor } from "../src/commands/keep-expected.ts";
import { DriveKeep } from "../src/drive/keep.ts";
import { keepCheckEntriesOf, keepCopyFor } from "../src/keep/rules.ts";
import { fieldOf } from "../src/pack/rules.ts";
import type { Ports } from "../src/shared/ports.ts";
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

function driveKeep(
  drive: RecordedDrive,
  folder = keepFolder,
  gog = drive.gog,
): DriveKeep {
  return new DriveKeep({
    folder,
    account: { ok: true, value: madeUpAccount },
    gog,
    write: drive.write,
    stage: drive.stage,
  });
}

async function stripSavedPlace(
  catalogue: Catalogue,
  rawKey: string,
): Promise<void> {
  const parsed = ArtifactKey.parse(rawKey);
  if (!parsed.ok) throw new Error(parsed.cause);
  const loaded = catalogue.artifact(parsed.value);
  if (loaded.kind !== "found" || loaded.value.kept === null)
    throw new Error(`Expected final kept record for ${rawKey}`);
  await catalogue.writeArtifact({
    ...loaded.value,
    kept: {
      name: loaded.value.kept.name,
      contentHash: loaded.value.kept.contentHash,
    },
  });
}

describe("review findings 6, 8, 9 and 10", () => {
  test("6: several faults on different paths are all named with their own fault while state keeps changed > missing > in-bin", async () => {
    const drive = new RecordedDrive();
    const studio = skeleton({ keepPort: driveKeep(drive) });
    try {
      const key = await makePreview(studio, "run-p4");
      expect(await studio.run(["artifact", "promote", key])).toMatchObject({
        causeCode: "SUCCESS_COMPLETED",
      });
      for (const entry of [...drive.entries.values()]) {
        if (entry.name === "source.md") drive.entries.delete(entry.id);
        if (entry.name === "audio.m4a") entry.sha256 = "0".repeat(64);
        if (entry.name === "provenance.json") entry.trashed = true;
      }
      const checked = await studio.run(["keep", "check"]);
      expect(checked).toMatchObject({ causeCode: "SUCCESS_UNCHANGED" });
      const entries = listIn(checked.data, "entries");
      expect(entries.length).toBe(1);
      expect(textIn(entries[0], "state")).toBe("changed");
      expect(fieldOf(entries[0], "paths")).toEqual([
        { path: "data/audio.m4a", state: "changed" },
        { path: "data/provenance.json", state: "in-bin" },
        { path: "data/source.md", state: "missing" },
      ]);
    } finally {
      rmSync(studio.home, { recursive: true });
    }
  });

  test("8a: pin is written before the first upload", async () => {
    const drive = new RecordedDrive({ rateLimitUploads: [1] });
    const studio = skeleton({ keepPort: driveKeep(drive) });
    try {
      await setTestSpendingCap(studio.stateRoot);
      const { run, yes } = await planMeme(studio, {
        caption: "Pin before upload",
        scene: "A pin written before the first byte leaves",
        size: "1024x1024",
      });
      expect(await studio.run(yes)).toMatchObject({
        causeCode: "SUCCESS_COMPLETED",
      });
      const key = `art-${run}`;
      const plan = await planPromoteMeme(studio, key);
      const catalogue = new Catalogue(join(studio.stateRoot, "catalogue"));
      expect(catalogue.keepPlace(plan.fingerprint)).toEqual({
        kind: "missing",
      });
      const failed = await studio.run(plan.yes);
      expect(failed.causeCode).not.toBe("SUCCESS_COMPLETED");
      expect(catalogue.keepPlace(plan.fingerprint)).toEqual({
        kind: "found",
        value: { contentHash: plan.fingerprint, folder: keepFolder },
      });
    } finally {
      rmSync(studio.home, { recursive: true });
    }
  });

  test("8b: pinned folder readiness check inside transaction refuses an unwritable pinned folder for audio promote", async () => {
    const drive = new RecordedDrive();
    const folderB = "made-up-keep-folder-B";
    drive.entries.set(folderB, {
      id: folderB,
      name: "writable setting folder",
      parent: "root",
      folder: true,
      md5: undefined,
      canAddChildren: true,
    });
    const probeStudio = skeleton({ keepPort: driveKeep(new RecordedDrive()) });
    let expectedHash: string;
    try {
      const probeKey = await makePreview(probeStudio, "run-8b");
      expect(
        await probeStudio.run(["artifact", "promote", probeKey]),
      ).toMatchObject({ causeCode: "SUCCESS_COMPLETED" });
      const probeCatalogue = new Catalogue(
        join(probeStudio.stateRoot, "catalogue"),
      );
      const parsed = ArtifactKey.parse(probeKey);
      if (!parsed.ok) throw new Error(parsed.cause);
      const loaded = probeCatalogue.artifact(parsed.value);
      if (loaded.kind !== "found" || loaded.value.kept === null)
        throw new Error("expected kept");
      expectedHash = loaded.value.kept.contentHash;
    } finally {
      rmSync(probeStudio.home, { recursive: true });
    }

    const pinnedEntry = drive.entries.get(keepFolder);
    if (pinnedEntry !== undefined) pinnedEntry.canAddChildren = false;

    const studio = skeleton({ keepPort: driveKeep(drive, folderB) });
    try {
      const key = await makePreview(studio, "run-8b");
      const catalogue = new Catalogue(join(studio.stateRoot, "catalogue"));
      await catalogue.createKeepPlace({
        contentHash: expectedHash,
        folder: keepFolder,
      });
      const writesBefore = drive.writes.length;
      const promoted = await studio.run(["artifact", "promote", key]);
      expect(promoted.causeCode).not.toBe("SUCCESS_COMPLETED");
      expect(promoted.message).toContain(keepFolder);
      expect(drive.writes.length).toBe(writesBefore);
    } finally {
      rmSync(studio.home, { recursive: true });
    }
  });

  test("8c: keep record checks both contentHash and saved place inside the lock", async () => {
    const drive = new RecordedDrive();
    let mutateAfterCheck: (() => Promise<void>) | null = null;
    const perRun = (): Ports["keep"] => ({
      kind: "per-run",
      module: "test-8c",
      settings: () => [],
      make: () => {
        const inner = driveKeep(drive);
        return {
          ok: true,
          value: {
            capabilities: inner.capabilities,
            keepFolder: inner.keepFolder,
            ready: (folder?: string) => inner.ready(folder),
            put: (copy, folder) => inner.put(copy, folder),
            find: (copy) => inner.find(copy),
            check: async (target) => {
              const answer = await inner.check(target);
              if (mutateAfterCheck !== null) {
                const run = mutateAfterCheck;
                mutateAfterCheck = null;
                await run();
              }
              return answer;
            },
            bin: (target) => inner.bin(target),
          },
        };
      },
    });
    const studio = skeleton({ keepAdapter: perRun });
    try {
      const catalogue = new Catalogue(join(studio.stateRoot, "catalogue"));

      const keyHash = await makePreview(studio, "run-8c-hash");
      expect(await studio.run(["artifact", "promote", keyHash])).toMatchObject({
        causeCode: "SUCCESS_COMPLETED",
      });
      await stripSavedPlace(catalogue, keyHash);
      const parsedHash = ArtifactKey.parse(keyHash);
      if (!parsedHash.ok) throw new Error(parsedHash.cause);

      const checkHash = await studio.run(["keep", "check"]);
      const yesHash = stringListIn(checkHash.data, "yesCommand");
      mutateAfterCheck = async () => {
        const current = catalogue.artifact(parsedHash.value);
        if (current.kind === "found" && current.value.kept !== null) {
          await catalogue.writeArtifact({
            ...current.value,
            kept: { ...current.value.kept, contentHash: "a".repeat(64) },
          });
        }
      };
      expect(await studio.run([...yesHash])).toMatchObject({
        causeCode: "DOMAIN_YES_MISMATCH",
      });
      const afterHash = catalogue.artifact(parsedHash.value);
      expect(
        afterHash.kind === "found" && afterHash.value.kept?.place,
      ).toBeUndefined();

      const keyPlace = await makePreview(studio, "run-8c-place");
      expect(await studio.run(["artifact", "promote", keyPlace])).toMatchObject(
        {
          causeCode: "SUCCESS_COMPLETED",
        },
      );
      await stripSavedPlace(catalogue, keyPlace);
      const parsedPlace = ArtifactKey.parse(keyPlace);
      if (!parsedPlace.ok) throw new Error(parsedPlace.cause);

      const checkPlace = await studio.run(["keep", "check"]);
      const yesPlace = stringListIn(checkPlace.data, "yesCommand");
      mutateAfterCheck = async () => {
        const current = catalogue.artifact(parsedPlace.value);
        if (current.kind === "found" && current.value.kept !== null) {
          await catalogue.writeArtifact({
            ...current.value,
            kept: { ...current.value.kept, place: "already-saved-id" },
          });
        }
      };
      expect(await studio.run([...yesPlace])).toMatchObject({
        causeCode: "DOMAIN_YES_MISMATCH",
      });
      const afterPlace = catalogue.artifact(parsedPlace.value);
      expect(afterPlace.kind === "found" && afterPlace.value.kept?.place).toBe(
        "already-saved-id",
      );
    } finally {
      rmSync(studio.home, { recursive: true });
    }
  });

  test("8d: expectedCopyFor rejects when rebuilt hash differs from recorded kept contentHash", async () => {
    const drive = new RecordedDrive();
    const studio = skeleton({ keepPort: driveKeep(drive) });
    try {
      const key = await makePreview(studio, "run-8d");
      expect(await studio.run(["artifact", "promote", key])).toMatchObject({
        causeCode: "SUCCESS_COMPLETED",
      });
      const catalogue = new Catalogue(join(studio.stateRoot, "catalogue"));
      const parsed = ArtifactKey.parse(key);
      if (!parsed.ok) throw new Error(parsed.cause);
      const loaded = catalogue.artifact(parsed.value);
      expect(loaded.kind).toBe("found");
      if (loaded.kind !== "found" || loaded.value.kept === null) return;
      const altered = {
        ...loaded.value,
        kept: { ...loaded.value.kept, contentHash: "0".repeat(64) },
      };
      const rebuilt = expectedCopyFor(catalogue, altered);
      expect(rebuilt.ok).toBe(false);
      if (!rebuilt.ok) expect(rebuilt.cause).toMatch(/does not match/);
    } finally {
      rmSync(studio.home, { recursive: true });
    }
  });

  test("9: unreadable row key from filename or null; promote refusal names folder ID and files without keep check; stale binned manifest beside live; saved ID without mimeType", async () => {
    const drive = new RecordedDrive();
    const studio = skeleton({ keepPort: driveKeep(drive) });
    try {
      const key = await makePreview(studio, "run-9");
      expect(await studio.run(["artifact", "promote", key])).toMatchObject({
        causeCode: "SUCCESS_COMPLETED",
      });
      const artifactsDir = join(studio.stateRoot, "catalogue", "artifacts");
      writeFileSync(join(artifactsDir, "art-broken.json"), "{bad");
      writeFileSync(join(artifactsDir, "not-a-key.json"), "{bad");

      const checked = await studio.run(["keep", "check"]);
      expect(checked).toMatchObject({ causeCode: "SUCCESS_UNCHANGED" });
      const entries = listIn(checked.data, "entries");
      const broken = entries.find(
        (entry) => fieldOf(entry, "artifact") === "art-broken",
      );
      const notAKey = entries.find(
        (entry) => fieldOf(entry, "artifact") === null,
      );
      expect(broken).toBeDefined();
      expect(textIn(broken, "state")).toBe("not-checked");
      expect(notAKey).toBeDefined();
      expect(textIn(notAKey, "state")).toBe("not-checked");
      expect(textIn(notAKey, "cause")).toContain("not-a-key.json");
    } finally {
      rmSync(studio.home, { recursive: true });
    }

    const drive2 = new RecordedDrive();
    const copy = keepCopyFor({
      kind: "audio-overview",
      artifact: "art-x",
      bytes: new Uint8Array([1]),
      sourceText: "x",
      provenance: {},
    });
    const kept = await driveKeep(drive2).put(copy);
    const oddGog: typeof drive2.gog = async (args) => {
      const reply = await drive2.gog(args);
      return args.includes(kept.place)
        ? {
            ...reply,
            stdout: reply.stdout.replace(/"mimeType":"[^"]*",?/, ""),
          }
        : reply;
    };
    const noMime = await driveKeep(drive2, keepFolder, oddGog).check({
      contentHash: copy.contentHash,
      entries: keepCheckEntriesOf(copy),
      place: kept.place,
    });
    expect(noMime.kind).toBe("not-checked");

    drive2.entries.set("old-manifest", {
      id: "old-manifest",
      name: "manifest-sha256.txt",
      parent: kept.place,
      folder: false,
      md5: "0".repeat(32),
      trashed: true,
    });
    expect(await driveKeep(drive2).find(copy)).toEqual(kept);

    for (const entry of drive2.entries.values()) {
      if (entry.name === "audio.m4a") entry.sha256 = "0".repeat(64);
    }
    const refusal = await driveKeep(drive2)
      .find(copy)
      .then(
        () => "no refusal",
        (error: unknown) =>
          error instanceof Error ? error.message : String(error),
      );
    expect(refusal).toContain(kept.place);
    expect(refusal).toContain("data/audio.m4a");
    expect(refusal).not.toContain("keep check");
  });

  test("10: messages and help call the saved Artifact ID the copy's Drive ID, not Keep place", async () => {
    const drive = new RecordedDrive();
    const studio = skeleton({ keepPort: driveKeep(drive) });
    try {
      const key = await makePreview(studio, "run-10");
      expect(await studio.run(["artifact", "promote", key])).toMatchObject({
        causeCode: "SUCCESS_COMPLETED",
      });
      const catalogue = new Catalogue(join(studio.stateRoot, "catalogue"));
      await stripSavedPlace(catalogue, key);

      const checked = await studio.run(["keep", "check"]);
      expect(checked.message).toMatch(/Drive ID/i);
      expect(checked.message).not.toMatch(/Keep place|saved place/i);

      const yes = stringListIn(checked.data, "yesCommand");
      const recorded = await studio.run([...yes]);
      expect(recorded).toMatchObject({ causeCode: "SUCCESS_COMPLETED" });
      expect(recorded.message).toMatch(/Drive ID/i);
      expect(recorded.message).not.toMatch(/Keep place/i);

      const wrong = await studio.run(["keep", "record", "--yes", "wrong"]);
      expect(wrong.message).toMatch(/Drive ID/i);
      expect(wrong.message).not.toMatch(/Keep place/i);
    } finally {
      rmSync(studio.home, { recursive: true });
    }
  });
});
