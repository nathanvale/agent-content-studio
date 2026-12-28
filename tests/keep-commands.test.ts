import { describe, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ArtifactKey } from "../src/artifact/rules.ts";
import { parseArtifact } from "../src/catalogue/artifact-record.ts";
import { Catalogue } from "../src/catalogue/catalogue.ts";
import { parseKept } from "../src/catalogue/kept-record.ts";
import { expectedCopyFor } from "../src/commands/keep-expected.ts";
import { builtInPacks } from "../src/commands/settings.ts";
import { DriveKeep } from "../src/drive/keep.ts";
import { keepCheckEntriesOf } from "../src/keep/rules.ts";
import { RecordedDrive, keepFolder } from "./support/fakes/drive.ts";
import {
  listIn,
  planMeme,
  planPromoteMeme,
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

async function makeMemeFinal(
  studio: ReturnType<typeof skeleton>,
  withReference = false,
) {
  const concept = withReference
    ? {
        caption: "Low tide, high hopes",
        scene: "A crab holds an umbrella on a wide beach.",
        size: "1024x1536",
        items: {
          characters: ["crab"],
          props: ["sandcastle-bucket", "beach-umbrella"],
          places: ["low-tide-beach"],
        },
      }
    : {
        caption: "Keep it safe",
        scene: "A neat folder on a sunny desk",
        size: "1024x1024",
      };
  const { run, yes } = await planMeme(
    studio,
    concept,
    withReference ? ["--archetype", "beach-ink"] : [],
  );
  expect(await studio.run(yes)).toMatchObject({
    causeCode: "SUCCESS_COMPLETED",
  });
  const artKey = `art-${run}`;
  const { fingerprint, yes: promoteYes } = await planPromoteMeme(
    studio,
    artKey,
  );
  expect(await studio.run(promoteYes)).toMatchObject({
    causeCode: "SUCCESS_COMPLETED",
  });
  return { key: artKey, fingerprint };
}

async function stripSavedPlace(
  catalogue: Catalogue,
  rawKey: string,
): Promise<string> {
  const parsed = ArtifactKey.parse(rawKey);
  if (!parsed.ok) throw new Error(parsed.cause);
  const loaded = catalogue.artifact(parsed.value);
  if (loaded.kind !== "found" || loaded.value.kept === null)
    throw new Error(`Expected final kept record for ${rawKey}`);
  const savedPlace = loaded.value.kept.place ?? "";
  const withoutPlace = {
    ...loaded.value,
    kept: {
      name: loaded.value.kept.name,
      contentHash: loaded.value.kept.contentHash,
    },
  };
  await catalogue.writeArtifact(withoutPlace);
  return savedPlace;
}

describe("expectedCopyFor promises A1 and A2", () => {
  test("A1: expectedCopyFor matches what promote really sent for audio and for a meme with references", async () => {
    const studio = skeleton({
      archetypes: [
        {
          name: "beach-ink",
          version: 1,
          about: "Reference keep check test.",
          packs: ["ink-style@1", "beach-day@1"],
        },
      ],
      packs: builtInPacks,
    });
    try {
      const audioKey = await makePreview(studio, "run-a1-audio");
      expect(await studio.run(["artifact", "promote", audioKey])).toMatchObject(
        {
          causeCode: "SUCCESS_COMPLETED",
        },
      );
      const meme = await makeMemeFinal(studio, true);
      const catalogue = new Catalogue(join(studio.stateRoot, "catalogue"));
      for (const [index, rawKey] of [audioKey, meme.key].entries()) {
        const parsedKey = ArtifactKey.parse(rawKey);
        if (!parsedKey.ok) throw new Error(parsedKey.cause);
        const loaded = catalogue.artifact(parsedKey.value);
        expect(loaded.kind).toBe("found");
        if (loaded.kind !== "found") continue;
        const rebuilt = expectedCopyFor(catalogue, loaded.value);
        expect(rebuilt.ok).toBe(true);
        if (!rebuilt.ok) continue;
        const sent = studio.fakes.keep.puts[index];
        expect(sent).toBeDefined();
        if (sent === undefined) continue;
        expect(rebuilt.copy.contentHash).toBe(sent.contentHash);
        expect(rebuilt.entries).toEqual(keepCheckEntriesOf(sent));
        if (index === 1) {
          expect(
            rebuilt.entries.some((entry) =>
              entry.path.startsWith("data/references/"),
            ),
          ).toBe(true);
        }
      }
    } finally {
      rmSync(studio.home, { recursive: true });
    }
  });

  test("A2: a copy that cannot be rebuilt is reported not-checked, never valid or missing", async () => {
    const drive = new RecordedDrive();
    const studio = skeleton({ keepPort: driveKeep(drive) });
    try {
      const key = await makePreview(studio, "run-a2");
      expect(await studio.run(["artifact", "promote", key])).toMatchObject({
        causeCode: "SUCCESS_COMPLETED",
      });
      const catalogue = new Catalogue(join(studio.stateRoot, "catalogue"));
      const parsedKey = ArtifactKey.parse(key);
      if (!parsedKey.ok) throw new Error(parsedKey.cause);
      rmSync(catalogue.audioPath(parsedKey.value, "final"));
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

describe("keeping copies promises C1 through C4", () => {
  test("C1: promote refuses a finished copy with a changed file, names it, and leaves Drive untouched", async () => {
    const drive = new RecordedDrive();
    const first = skeleton({ keepPort: driveKeep(drive) });
    const second = skeleton({ keepPort: driveKeep(drive) });
    try {
      const key1 = await makePreview(first, "run-c1");
      expect(await first.run(["artifact", "promote", key1])).toMatchObject({
        causeCode: "SUCCESS_COMPLETED",
      });
      for (const entry of drive.entries.values()) {
        if (entry.name === "audio.m4a") {
          entry.sha256 = "0".repeat(64);
          entry.md5 = "0".repeat(32);
        }
      }
      const writesBefore = drive.writes.length;
      const key2 = await makePreview(second, "run-c1");
      const refused = await second.run(["artifact", "promote", key2]);
      expect(refused.causeCode).not.toBe("SUCCESS_COMPLETED");
      expect(refused.message).toContain("data/audio.m4a");
      expect(drive.writes.length).toBe(writesBefore);
    } finally {
      rmSync(first.home, { recursive: true });
      rmSync(second.home, { recursive: true });
    }
  });

  test("C2: a copy started in one folder finishes there after the Setting changes, with one folder, and ready checks that folder", async () => {
    const drive = new RecordedDrive();
    const folderA = keepFolder;
    const folderB = "made-up-keep-folder-02";
    drive.entries.set(folderB, {
      id: folderB,
      name: "second keep folder",
      parent: "root",
      folder: true,
      md5: undefined,
      canAddChildren: false,
    });
    let activeFolder = folderA;
    const readyChecked: string[] = [];
    const studio = skeleton({
      keepAdapter: () => ({
        kind: "client",
        module: "test-drive",
        settings: () => [],
        make: () => {
          const inner = driveKeep(drive, activeFolder);
          return {
            ok: true,
            value: {
              capabilities: inner.capabilities,
              keepFolder: inner.keepFolder,
              ready: (folder?: string) => {
                readyChecked.push(folder ?? inner.keepFolder);
                return inner.ready(folder);
              },
              put: (copy, folder) => inner.put(copy, folder),
              find: (copy) => inner.find(copy),
              check: (target) => inner.check(target),
            },
          };
        },
      }),
    });
    try {
      const { run, yes } = await planMeme(studio, {
        caption: "Folder pin",
        scene: "A folder pinned to one shelf",
        size: "1024x1024",
      });
      expect(await studio.run(yes)).toMatchObject({
        causeCode: "SUCCESS_COMPLETED",
      });
      const key = `art-${run}`;
      const { fingerprint: hash, yes: promoteYes } = await planPromoteMeme(
        studio,
        key,
      );
      const catalogue = new Catalogue(join(studio.stateRoot, "catalogue"));
      await catalogue.createKeepPlace({ contentHash: hash, folder: folderA });
      activeFolder = folderB;
      const promoted = await studio.run(promoteYes);
      expect(promoted).toMatchObject({ causeCode: "SUCCESS_COMPLETED" });
      expect([...new Set(readyChecked)]).toEqual([folderA]);
      const bags = [...drive.entries.values()].filter(
        (entry) => entry.folder && entry.name === hash,
      );
      expect(bags.length).toBe(1);
      expect(bags[0]?.parent).toBe(folderA);
    } finally {
      rmSync(studio.home, { recursive: true });
    }
  });

  test("C3: every existing record shape still opens, and a malformed place makes the record unreadable", () => {
    expect(parseKept(null)).toBeNull();
    expect(parseKept({ name: "art-1", contentHash: "a".repeat(64) })).toEqual({
      name: "art-1",
      contentHash: "a".repeat(64),
    });
    expect(
      parseKept({
        name: "art-1",
        contentHash: "a".repeat(64),
        place: "drive-id-01",
      }),
    ).toEqual({
      name: "art-1",
      contentHash: "a".repeat(64),
      place: "drive-id-01",
    });
    for (const bad of ["", "  ", "a\nb", 42, null, {}]) {
      expect(
        parseKept({ name: "art-1", contentHash: "a".repeat(64), place: bad }),
      ).toBeUndefined();
    }
    expect(
      parseArtifact({
        key: "art-run-legacy",
        stage: "final",
        jobKey: "job-1",
        audioSha256: "a".repeat(64),
        provenance: {
          sourceName: "note.md",
          sourceSha256: "b".repeat(64),
          studio: "fake",
          settings: {
            archetype: "audio-overview",
            packReferences: [],
            profile: null,
            values: [],
          },
        },
        kept: { name: "art-run-legacy", contentHash: "c".repeat(64) },
      }),
    ).toBeDefined();
  });

  test("C4: the Keep copy fingerprint is identical with and without a saved Drive ID, and Drive ID never enters Provenance", async () => {
    const drive = new RecordedDrive();
    const studio = skeleton({ keepPort: driveKeep(drive) });
    try {
      const key = await makePreview(studio, "run-c4");
      expect(await studio.run(["artifact", "promote", key])).toMatchObject({
        causeCode: "SUCCESS_COMPLETED",
      });
      const catalogue = new Catalogue(join(studio.stateRoot, "catalogue"));
      const parsedKey = ArtifactKey.parse(key);
      if (!parsedKey.ok) throw new Error(parsedKey.cause);
      const withId = catalogue.artifact(parsedKey.value);
      expect(withId.kind).toBe("found");
      if (withId.kind !== "found" || withId.value.kept === null) return;
      const savedPlace = withId.value.kept.place;
      expect(savedPlace).toBeDefined();
      const rebuiltWithId = expectedCopyFor(catalogue, withId.value);
      const withoutId = {
        ...withId.value,
        kept: {
          name: withId.value.kept.name,
          contentHash: withId.value.kept.contentHash,
        },
      };
      const rebuiltWithoutId = expectedCopyFor(catalogue, withoutId);
      expect(rebuiltWithId.ok).toBe(true);
      expect(rebuiltWithoutId.ok).toBe(true);
      if (!rebuiltWithId.ok || !rebuiltWithoutId.ok) return;
      expect(rebuiltWithId.copy.contentHash).toBe(
        rebuiltWithoutId.copy.contentHash,
      );
      expect(JSON.stringify(withId.value.provenance)).not.toContain(
        savedPlace ?? "",
      );
      expect(
        rebuiltWithId.copy.files.some((file) =>
          new TextDecoder().decode(file.bytes).includes(savedPlace ?? ""),
        ),
      ).toBe(false);
    } finally {
      rmSync(studio.home, { recursive: true });
    }
  });
});

describe("keep check and keep record promises D1, D2, E1 and E2", () => {
  test("D1 and D2: one unreadable record is listed and the rest are checked; message never says all is well when one is not checked", async () => {
    const drive = new RecordedDrive();
    const studio = skeleton({ keepPort: driveKeep(drive) });
    try {
      const key = await makePreview(studio, "run-d1");
      expect(await studio.run(["artifact", "promote", key])).toMatchObject({
        causeCode: "SUCCESS_COMPLETED",
      });
      writeFileSync(
        join(studio.stateRoot, "catalogue", "artifacts", "art-broken.json"),
        "{not-json",
      );
      const checked = await studio.run(["keep", "check"]);
      expect(checked).toMatchObject({ causeCode: "SUCCESS_UNCHANGED" });
      expect(checked.message).toContain("1 valid");
      expect(checked.message).toContain("1 not checked");
      expect(checked.message).toContain("cannot bring a lost file back");
      expect(checked.message).not.toMatch(/^All /);
      const entries = listIn(checked.data, "entries");
      expect(entries.map((entry) => textIn(entry, "state")).toSorted()).toEqual(
        ["not-checked", "valid"],
      );
    } finally {
      rmSync(studio.home, { recursive: true });
    }
  });

  test("keep check is refused with Drive repair when no copy at all can be checked because Drive cannot be used", async () => {
    const drive = new RecordedDrive();
    let offline = false;
    const studio = skeleton({
      keepAdapter: () => ({
        kind: "client",
        module: "test-drive",
        settings: () => [],
        make: () => ({
          ok: true,
          value: driveKeep(
            offline ? new RecordedDrive({ signedOut: true }) : drive,
          ),
        }),
      }),
    });
    try {
      const key = await makePreview(studio, "run-d-offline");
      expect(await studio.run(["artifact", "promote", key])).toMatchObject({
        causeCode: "SUCCESS_COMPLETED",
      });
      offline = true;
      const checked = await studio.run(["keep", "check"]);
      expect(checked).toMatchObject({ causeCode: "DOMAIN_KEEP_REFUSED" });
      expect(checked.message).toContain("not signed in");
    } finally {
      rmSync(studio.home, { recursive: true });
    }
  });

  test("E1 and E2: keep record refuses wrong yes or changed list, records found places for multiple artifacts, and never replaces a saved ID", async () => {
    const drive = new RecordedDrive();
    const studio = skeleton({ keepPort: driveKeep(drive) });
    try {
      const key1 = await makePreview(studio, "run-e1");
      const key2 = await makePreview(studio, "run-e2");
      const key3 = await makePreview(studio, "run-e3");
      for (const key of [key1, key2, key3]) {
        expect(await studio.run(["artifact", "promote", key])).toMatchObject({
          causeCode: "SUCCESS_COMPLETED",
        });
      }
      const catalogue = new Catalogue(join(studio.stateRoot, "catalogue"));
      const place1 = await stripSavedPlace(catalogue, key1);
      const place2 = await stripSavedPlace(catalogue, key2);
      const parsed3 = ArtifactKey.parse(key3);
      if (!parsed3.ok) throw new Error(parsed3.cause);
      const original3 = catalogue.artifact(parsed3.value);
      if (original3.kind !== "found" || original3.value.kept === null)
        throw new Error("Expected key3");
      const saved3 = original3.value.kept.place;
      expect(saved3).toBeDefined();

      const checked = await studio.run(["keep", "check"]);
      expect(checked).toMatchObject({ causeCode: "SUCCESS_UNCHANGED" });
      const toRecord = listIn(checked.data, "toRecord");
      const fingerprint = textIn(checked.data, "fingerprint");
      const yesCommand = stringListIn(checked.data, "yesCommand");
      expect(toRecord.map((entry) => textIn(entry, "artifact"))).toEqual([
        key1,
        key2,
      ]);
      expect(yesCommand).toEqual(["keep", "record", "--yes", fingerprint]);

      const wrongYes = await studio.run(["keep", "record", "--yes", "wrong"]);
      expect(wrongYes).toMatchObject({ causeCode: "DOMAIN_YES_MISMATCH" });
      const parsed1 = ArtifactKey.parse(key1);
      if (!parsed1.ok) throw new Error(parsed1.cause);
      const afterWrong = catalogue.artifact(parsed1.value);
      expect(
        afterWrong.kind === "found" && afterWrong.value.kept?.place,
      ).toBeUndefined();

      const writesBefore = drive.writes.length;
      const recorded = await studio.run([...yesCommand]);
      expect(recorded).toMatchObject({ causeCode: "SUCCESS_COMPLETED" });
      expect(drive.writes.length).toBe(writesBefore);

      const loaded1 = catalogue.artifact(parsed1.value);
      const parsed2 = ArtifactKey.parse(key2);
      if (!parsed2.ok) throw new Error(parsed2.cause);
      const loaded2 = catalogue.artifact(parsed2.value);
      const loaded3 = catalogue.artifact(parsed3.value);
      expect(loaded1.kind === "found" && loaded1.value.kept?.place).toBe(
        place1,
      );
      expect(loaded2.kind === "found" && loaded2.value.kept?.place).toBe(
        place2,
      );
      expect(loaded3.kind === "found" && loaded3.value.kept?.place).toBe(
        saved3,
      );

      const secondRun = await studio.run([...yesCommand]);
      expect(secondRun).toMatchObject({ causeCode: "DOMAIN_YES_MISMATCH" });
    } finally {
      rmSync(studio.home, { recursive: true });
    }
  });
});
