import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { ArtifactKey, RunKey } from "../src/artifact/rules.ts";
import { Catalogue } from "../src/catalogue/catalogue.ts";
import { DriveKeep } from "../src/drive/keep.ts";
import { PictureProgramStudio } from "../src/image-studio/image-studio.ts";
import { keepCopyFor } from "../src/keep/rules.ts";
import { memeKeepPlan } from "../src/commands/meme-final.ts";
import { FakeCredentials } from "./support/fakes/credentials.ts";
import { FakeKeep } from "./support/fakes/keep.ts";
import { keepFolder, RecordedDrive } from "./support/fakes/drive.ts";
import { planRemove } from "./support/meme-remove.ts";
import { madeUpConcept, planMeme, setTestSpendingCap } from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

describe("meme remove ports and symlinks (promises 10, 11, 15)", () => {
  test("promise 10: DriveKeep.bin moves to bin with --force (never --permanent), second call is in-bin, wrong name/file/duplicates refused untouched", async () => {
    const makeDriveKeep = (drive: RecordedDrive) =>
      new DriveKeep({
        folder: keepFolder,
        account: { ok: true, value: "made-up@example.com" },
        gog: drive.gog,
        write: drive.write,
        stage: drive.stage,
      });
    const drive = new RecordedDrive();
    const keep = makeDriveKeep(drive);
    const copy = keepCopyFor({
      kind: "meme-image",
      artifact: "art-run-drive-1",
      bytes: new Uint8Array([1, 2, 3]),
      sourceText: JSON.stringify(madeUpConcept),
      provenance: {
        kind: "meme-image",
        caption: madeUpConcept.caption,
        scene: madeUpConcept.scene,
        size: madeUpConcept.size,
      },
    });
    const hash = copy.contentHash;
    const saved = await keep.put(copy);
    expect(saved.place.length).toBeGreaterThan(0);

    const moved = await keep.bin({
      contentHash: hash,
      place: saved.place,
      keepFolder,
    });
    expect(moved).toEqual({ kind: "moved", place: saved.place });
    const deleteCalls = drive.calls.filter(
      (call) => call[0] === "drive" && call[1] === "delete",
    );
    expect(deleteCalls.length).toBe(1);
    expect(deleteCalls[0]).toContain("--force");
    expect(deleteCalls[0]).not.toContain("--permanent");

    const second = await keep.bin({
      contentHash: hash,
      place: saved.place,
      keepFolder,
    });
    expect(second).toEqual({ kind: "in-bin", place: saved.place });
    expect(
      drive.calls.filter((call) => call[0] === "drive" && call[1] === "delete")
        .length,
    ).toBe(1);

    const wrongName = await keep.bin({
      contentHash: "b".repeat(64),
      place: saved.place,
      keepFolder,
    });
    expect(wrongName.kind).toBe("refused");
    if (wrongName.kind === "refused") {
      expect(wrongName.repair).toContain("meme remove");
    }

    const driveFile = new RecordedDrive();
    const keepFile = makeDriveKeep(driveFile);
    const fileHash = "c".repeat(64);
    driveFile.seedItem({
      id: "file-not-folder-1",
      name: fileHash,
      parent: keepFolder,
      folder: false,
    });
    const fileAns = await keepFile.bin({
      contentHash: fileHash,
      place: "file-not-folder-1",
      keepFolder,
    });
    expect(fileAns.kind).toBe("refused");
    expect(
      driveFile.calls.filter(
        (call) => call[0] === "drive" && call[1] === "delete",
      ),
    ).toEqual([]);

    const driveDup = new RecordedDrive();
    const keepDup = makeDriveKeep(driveDup);
    const dupHash = "d".repeat(64);
    driveDup.seedItem({
      id: "dup-1",
      name: dupHash,
      parent: keepFolder,
      folder: true,
    });
    driveDup.seedItem({
      id: "dup-2",
      name: dupHash,
      parent: keepFolder,
      folder: true,
    });
    const dupAns = await keepDup.bin({ contentHash: dupHash, keepFolder });
    expect(dupAns.kind).toBe("refused");
    expect(
      driveDup.calls.filter(
        (call) => call[0] === "drive" && call[1] === "delete",
      ),
    ).toEqual([]);
  });

  test("promise 11: unfinished Drive copy and copy with no saved ID are found and moved; missing local file warns plainly", async () => {
    const keep = new FakeKeep();
    const studio = skeleton({
      keepPort: keep,
      initialNow: Date.UTC(2026, 11, 15, 10, 0, 0),
    });
    try {
      await setTestSpendingCap(studio.stateRoot, "5.00");
      const p1 = await planMeme(studio, madeUpConcept);
      expect((await studio.run(p1.yes)).causeCode).toBe("SUCCESS_COMPLETED");
      const cat = new Catalogue(join(studio.stateRoot, "catalogue"));
      const r1Key = RunKey.parse(p1.run);
      if (!r1Key.ok) throw new Error("Expected key");
      const art1 = cat.artifact(ArtifactKey.forRun(r1Key.value));
      if (art1.kind !== "found" || art1.value.kind !== "meme-image")
        throw new Error("Expected meme artifact");
      const rebuilt = memeKeepPlan(cat, art1.value);
      if (!rebuilt.ok) throw new Error("Expected rebuildable keep plan");
      const unfinishedHash = rebuilt.copy.contentHash;
      keep.addUnfinished(unfinishedHash, "drive-unfinished-id-9");
      await cat.createKeepPlace({
        contentHash: unfinishedHash,
        folder: keepFolder,
      });

      const rp1 = await planRemove(studio, p1.run);
      const done1 = await studio.run(rp1.yes);
      expect(done1.causeCode, done1.message).toBe("SUCCESS_COMPLETED");
      expect(keep.calls).toContain(`bin ${unfinishedHash}`);

      const p2 = await planMeme(studio, {
        ...madeUpConcept,
        caption: "Missing local preview case",
      });
      expect((await studio.run(p2.yes)).causeCode).toBe("SUCCESS_COMPLETED");
      const r2Key = RunKey.parse(p2.run);
      if (!r2Key.ok) throw new Error("Expected key");
      unlinkSync(cat.imagePath(ArtifactKey.forRun(r2Key.value), "preview"));

      const rp2 = await planRemove(studio, p2.run);
      const done2 = await studio.run(rp2.yes);
      expect(done2.causeCode, done2.message).toBe("SUCCESS_COMPLETED");
      expect(done2.message).toContain("could not be looked for");
    } finally {
      rmSync(studio.home, { recursive: true, force: true });
    }
  });

  test("promise 15: symlinks in any place are not followed, and unknown file in Run folder stays and is named", async () => {
    const privateFolder = testFolder("remove-p15-priv-");
    const studioRoot = testFolder("remove-p15-studio-");
    const outsideDir = testFolder("remove-p15-outside-");
    const outsideTarget = join(outsideDir, "precious.txt");
    writeFileSync(outsideTarget, "DO_NOT_TOUCH_OUTSIDE_BYTES");

    const picStudio = new PictureProgramStudio({
      picturesFolder: studioRoot,
      credentials: new FakeCredentials(new Map()),
      program: "/bin/false",
      credential: "unused",
      now: () => Date.UTC(2026, 11, 15, 10, 0, 0),
    });
    const studio = skeleton({
      privateFolder,
      imageStudioPort: () => picStudio,
      initialNow: Date.UTC(2026, 11, 15, 10, 0, 0),
    });
    try {
      const cat = new Catalogue(join(studio.stateRoot, "catalogue"));
      const runKey = RunKey.parse("run-sym-1");
      if (!runKey.ok) throw new Error("Expected key");
      const artKey = ArtifactKey.forRun(runKey.value);
      await cat.writeRun({
        kind: "active",
        run: runKey.value,
        requestSha256: "e".repeat(64),
        askedBy: "sam",
        imageStudio: { kind: "studio", studio: picStudio.capabilities.studio },
        spending: {
          order: 1,
          day: "2026-12-15",
          month: "2026-12",
          reserveCost: 70_000,
          settleCost: 70_000,
          ending: "done",
          causeCode: null,
        },
      });
      const rf = join(privateFolder, "reactions");
      mkdirSync(rf, { recursive: true });
      symlinkSync(outsideTarget, join(rf, `${artKey.text}.recipient.json`));

      const runDir = join(studioRoot, runKey.value.text);
      mkdirSync(runDir, { recursive: true });
      writeFileSync(
        join(runDir, "request.json"),
        JSON.stringify({ run: runKey.value.text }),
      );
      const unknownFile = join(runDir, "notes-by-human.txt");
      writeFileSync(unknownFile, "keep me");

      const planRefused = await studio.run([
        "meme",
        "remove",
        "plan",
        runKey.value.text,
      ]);
      expect(planRefused.outcome).toBe("refused");
      expect(planRefused.message).toContain("symbolic link");
      expect(readFileSync(outsideTarget, "utf8")).toBe(
        "DO_NOT_TOUCH_OUTSIDE_BYTES",
      );

      unlinkSync(join(rf, `${artKey.text}.recipient.json`));
      const planned = await planRemove(studio, runKey.value.text);
      symlinkSync(outsideTarget, join(rf, `${artKey.text}.recipient.json`));
      const refusedSym = await studio.run(planned.yes);
      expect(refusedSym.outcome).toBe("refused");
      expect(readFileSync(outsideTarget, "utf8")).toBe(
        "DO_NOT_TOUCH_OUTSIDE_BYTES",
      );

      unlinkSync(join(rf, `${artKey.text}.recipient.json`));
      const finished = await studio.run(planned.yes);
      expect(finished.causeCode, finished.message).toBe("SUCCESS_COMPLETED");
      expect(existsSync(unknownFile)).toBe(true);
      expect(readFileSync(unknownFile, "utf8")).toBe("keep me");
      expect(finished.message).toContain(unknownFile);
      expect(readFileSync(outsideTarget, "utf8")).toBe(
        "DO_NOT_TOUCH_OUTSIDE_BYTES",
      );
      expect(existsSync(cat.conceptPath(artKey))).toBe(false);
      expect(existsSync(cat.artifactPath(artKey))).toBe(false);

      const keepCheck = await studio.run(["keep", "check", artKey.text]);
      expect(keepCheck.outcome).toBe("refused");
      const promoteCheck = await studio.run([
        "artifact",
        "promote",
        "plan",
        artKey.text,
      ]);
      expect(promoteCheck.outcome).toBe("refused");
      expect(promoteCheck.message).toContain("removed");
      const reactCheck = await studio.run([
        "meme",
        "reaction",
        "plan",
        runKey.value.text,
        "--from",
        "recipient",
        "--as",
        "loved",
      ]);
      expect(reactCheck.outcome).toBe("refused");
      expect(reactCheck.message).toContain("removed");
    } finally {
      rmSync(studio.home, { recursive: true, force: true });
      rmSync(privateFolder, { recursive: true, force: true });
      rmSync(studioRoot, { recursive: true, force: true });
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });
});
