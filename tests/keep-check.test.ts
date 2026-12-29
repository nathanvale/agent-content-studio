import { describe, expect, test } from "bun:test";
import { DriveKeep } from "../src/drive/keep.ts";
import { keepCheckEntriesOf, keepCopyFor } from "../src/keep/rules.ts";
import type { KeepCheckAnswer, KeepCopy } from "../src/keep/rules.ts";
import { RecordedDrive, keepFolder } from "./support/fakes/drive.ts";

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

function madeUpAudioCopy(artifact = "art-run-check"): KeepCopy {
  return keepCopyFor({
    kind: "audio-overview",
    artifact,
    bytes: new TextEncoder().encode("made-up audio bytes"),
    sourceText: "# Made up\n",
    provenance: { sourceName: "made-up.md" },
  });
}

function targetOf(copy: KeepCopy, place?: string) {
  return {
    contentHash: copy.contentHash,
    entries: keepCheckEntriesOf(copy),
    ...(place !== undefined ? { place } : {}),
  };
}

function entryByName(drive: RecordedDrive, name: string) {
  return [...drive.entries.values()].find((entry) => entry.name === name);
}

function refusalOf(pending: Promise<unknown>): Promise<string> {
  return pending.then(
    () => "no refusal",
    (error: unknown) =>
      error instanceof Error ? error.message : String(error),
  );
}

describe("DriveKeep.check promises B1 through B6", () => {
  test("B1: a deleted file is reported missing by path, and find refuses it", async () => {
    const drive = new RecordedDrive();
    const copy = madeUpAudioCopy();
    const kept = await driveKeep(drive).put(copy);
    const audio = entryByName(drive, "audio.m4a");
    if (audio !== undefined) drive.entries.delete(audio.id);
    expect(await driveKeep(drive).check(targetOf(copy, kept.place))).toEqual({
      kind: "missing",
      place: kept.place,
      paths: [{ path: "data/audio.m4a", state: "missing" }],
    });
    expect(await refusalOf(driveKeep(drive).find(copy))).toMatch(
      /data\/audio\.m4a/,
    );
  });

  test("B2: a changed file is reported changed by path using sha256Checksum or md5Checksum fallback", async () => {
    const drive = new RecordedDrive();
    const copy = madeUpAudioCopy();
    const kept = await driveKeep(drive).put(copy);
    const audio = entryByName(drive, "audio.m4a");
    if (audio !== undefined) audio.sha256 = "0".repeat(64);
    expect(await driveKeep(drive).check(targetOf(copy, kept.place))).toEqual({
      kind: "changed",
      place: kept.place,
      paths: [{ path: "data/audio.m4a", state: "changed" }],
    });

    const md5Only = new RecordedDrive({ omitSha256: true });
    const keptMd5 = await driveKeep(md5Only).put(copy);
    expect(
      await driveKeep(md5Only).check(targetOf(copy, keptMd5.place)),
    ).toEqual({ kind: "valid", place: keptMd5.place });
    const audioMd5 = entryByName(md5Only, "audio.m4a");
    if (audioMd5 !== undefined) audioMd5.md5 = "0".repeat(32);
    expect(
      await driveKeep(md5Only).check(targetOf(copy, keptMd5.place)),
    ).toEqual({
      kind: "changed",
      place: keptMd5.place,
      paths: [{ path: "data/audio.m4a", state: "changed" }],
    });

    const noChecksum = new RecordedDrive({ omitSha256: true, omitMd5: true });
    const other = new RecordedDrive();
    const placed = await driveKeep(other).put(copy);
    for (const [id, entry] of other.entries) {
      noChecksum.entries.set(id, {
        ...entry,
        md5: undefined,
        sha256: undefined,
      });
    }
    const noChecksumAnswer = await driveKeep(noChecksum).check(
      targetOf(copy, placed.place),
    );
    expect(noChecksumAnswer.kind).toBe("not-checked");
    if (noChecksumAnswer.kind === "not-checked")
      expect(noChecksumAnswer.cause).toContain("no checksum");
  });

  test("B3: offline, signed out, rate limited, gog missing, malformed and timed-out are each not checked", async () => {
    const copy = madeUpAudioCopy();
    const target = targetOf(copy);
    const offline = await driveKeep(new RecordedDrive({ offline: true })).check(
      target,
    );
    const signedOut = await driveKeep(
      new RecordedDrive({ signedOut: true }),
    ).check(target);
    const rateLimited = await driveKeep(
      new RecordedDrive({ rateLimited: true }),
    ).check(target);
    const missingGog = await new DriveKeep({
      folder: keepFolder,
      account: { ok: true, value: madeUpAccount },
      gog: () => Promise.resolve({ kind: "not-found" }),
      write: () => Promise.reject(new Error("no write")),
      stage: new RecordedDrive().stage,
    }).check(target);
    const timedOut = await new DriveKeep({
      folder: keepFolder,
      account: { ok: true, value: madeUpAccount },
      gog: () => Promise.resolve({ kind: "timed-out" }),
      write: () => Promise.reject(new Error("no write")),
      stage: new RecordedDrive().stage,
    }).check(target);
    const malformed = await new DriveKeep({
      folder: keepFolder,
      account: { ok: true, value: madeUpAccount },
      gog: () =>
        Promise.resolve({
          kind: "exited",
          exitCode: 0,
          stdout: "not-json",
          stderr: "",
        }),
      write: () => Promise.reject(new Error("no write")),
      stage: new RecordedDrive().stage,
    }).check(target);
    for (const answer of [
      offline,
      signedOut,
      rateLimited,
      missingGog,
      timedOut,
      malformed,
    ]) {
      expect(answer.kind).toBe("not-checked");
    }
  });

  test("B4: a binned folder and a binned file are each reported in-bin, not missing", async () => {
    const drive = new RecordedDrive();
    const copy = madeUpAudioCopy();
    const kept = await driveKeep(drive).put(copy);
    const audio = entryByName(drive, "audio.m4a");
    if (audio !== undefined) audio.trashed = true;
    expect(await driveKeep(drive).check(targetOf(copy, kept.place))).toEqual({
      kind: "in-bin",
      place: kept.place,
      paths: [{ path: "data/audio.m4a", state: "in-bin" }],
    });
    if (audio !== undefined) audio.trashed = false;
    const bag = entryByName(drive, copy.contentHash);
    if (bag !== undefined) bag.trashed = true;
    expect(await driveKeep(drive).check(targetOf(copy, kept.place))).toEqual({
      kind: "in-bin",
      place: kept.place,
      paths: [],
    });
    expect(await driveKeep(drive).check(targetOf(copy))).toEqual({
      kind: "in-bin",
      place: kept.place,
      paths: [],
    });
    if (bag !== undefined) bag.trashed = false;
    const dataFolder = entryByName(drive, "data");
    if (dataFolder !== undefined) dataFolder.trashed = true;
    expect(await driveKeep(drive).check(targetOf(copy, kept.place))).toEqual({
      kind: "in-bin",
      place: kept.place,
      paths: [
        { path: "data/audio.m4a", state: "in-bin" },
        { path: "data/provenance.json", state: "in-bin" },
        { path: "data/source.md", state: "in-bin" },
      ],
    });
    if (dataFolder !== undefined) drive.entries.delete(dataFolder.id);
    expect(await driveKeep(drive).check(targetOf(copy, kept.place))).toEqual({
      kind: "missing",
      place: kept.place,
      paths: [
        { path: "data/audio.m4a", state: "missing" },
        { path: "data/provenance.json", state: "missing" },
        { path: "data/source.md", state: "missing" },
      ],
    });
    if (bag !== undefined) bag.trashed = true;
    const manifest = entryByName(drive, "manifest-sha256.txt");
    if (manifest !== undefined) manifest.trashed = true;
    expect(await refusalOf(driveKeep(drive).find(copy))).toMatch(
      /in Drive's bin/,
    );
  });

  test("B5: a copy moved elsewhere in Drive is found both with and without a saved ID; multiple live matches are not checked", async () => {
    const drive = new RecordedDrive();
    const copy = madeUpAudioCopy();
    const kept = await driveKeep(drive).put(copy);
    const bag = entryByName(drive, copy.contentHash);
    if (bag !== undefined) bag.parent = "somewhere-else-folder";
    expect(await driveKeep(drive).check(targetOf(copy, kept.place))).toEqual({
      kind: "valid",
      place: kept.place,
    });
    expect(await driveKeep(drive).check(targetOf(copy))).toEqual({
      kind: "valid",
      place: kept.place,
    });
    drive.entries.set("second-live-bag", {
      id: "second-live-bag",
      name: copy.contentHash,
      parent: "another-folder",
      folder: true,
      md5: undefined,
    });
    const multiAnswer = await driveKeep(drive).check(targetOf(copy));
    expect(multiAnswer.kind).toBe("not-checked");
    if (multiAnswer.kind === "not-checked")
      expect(multiAnswer.cause).toContain("2 live Keep copies");
  });

  test("B6: check never writes or downloads anything; duplicate live files report changed; 100-item search is not checked", async () => {
    const drive = new RecordedDrive();
    const copy = madeUpAudioCopy();
    const kept = await driveKeep(drive).put(copy);
    const writesBefore = drive.writes.length;
    const writtenBefore = drive.written.length;
    const keep = new DriveKeep({
      folder: keepFolder,
      account: { ok: true, value: madeUpAccount },
      gog: drive.gog,
      write: () =>
        Promise.reject(new Error("check must never use write channel")),
      stage: () => Promise.reject(new Error("check must never stage files")),
    });
    expect(await keep.check(targetOf(copy, kept.place))).toEqual({
      kind: "valid",
      place: kept.place,
    });
    expect({
      writesAdded: drive.writes.length - writesBefore,
      writtenAdded: drive.written.length - writtenBefore,
    }).toEqual({ writesAdded: 0, writtenAdded: 0 });

    const audio = entryByName(drive, "audio.m4a");
    if (audio !== undefined) {
      drive.entries.set("dup-audio", {
        ...audio,
        id: "dup-audio",
      });
    }
    expect(await keep.check(targetOf(copy, kept.place))).toEqual({
      kind: "changed",
      place: kept.place,
      paths: [{ path: "data/audio.m4a", state: "changed" }],
    });
    drive.entries.delete("dup-audio");

    const dataFolder = entryByName(drive, "data");
    if (dataFolder !== undefined) {
      for (let i = 0; i < 100; i += 1) {
        drive.entries.set(`filler-${String(i)}`, {
          id: `filler-${String(i)}`,
          name: `extra-${String(i)}.txt`,
          parent: dataFolder.id,
          folder: false,
          md5: "a".repeat(32),
          sha256: "a".repeat(64),
        });
      }
    }
    const limitAnswer = await keep.check(targetOf(copy, kept.place));
    expect(limitAnswer.kind).toBe("not-checked");
    if (limitAnswer.kind === "not-checked")
      expect(limitAnswer.cause).toContain("did not return the whole list");
  });
});

function mutateAndModel(
  drive: RecordedDrive,
  copy: KeepCopy,
  place: string,
  pickInt: (max: number) => number,
): KeepCheckAnswer {
  if (pickInt(10) === 0) {
    const bag = entryByName(drive, copy.contentHash);
    if (bag !== undefined) bag.trashed = true;
    return { kind: "in-bin", place, paths: [] };
  }
  const perPath = new Map<string, "missing" | "changed" | "in-bin">();
  for (const entry of copy.files) {
    const base = entry.path.slice(entry.path.lastIndexOf("/") + 1);
    const item = [...drive.entries.values()].find(
      (candidate) => !candidate.folder && candidate.name === base,
    );
    if (item === undefined) continue;
    const action = pickInt(6);
    if (action === 0) {
      drive.entries.delete(item.id);
      perPath.set(entry.path, "missing");
    } else if (action === 1) {
      item.sha256 = "f".repeat(64);
      perPath.set(entry.path, "changed");
    } else if (action === 2) {
      item.trashed = true;
      perPath.set(entry.path, "in-bin");
    }
  }
  const paths = [...perPath.entries()]
    .map(([path, state]) => ({ path, state }))
    .toSorted((left, right) =>
      left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
    );
  const states = new Set(perPath.values());
  if (states.has("changed")) return { kind: "changed", place, paths };
  if (states.has("missing")) return { kind: "missing", place, paths };
  if (states.has("in-bin")) return { kind: "in-bin", place, paths };
  return { kind: "valid", place };
}

describe("generated keep-check model test", () => {
  test("generated: random copies with random deleted, changed or binned files match the simple model", async () => {
    const seed = 20261228;
    process.stdout.write(`keep-check generated test seed=${String(seed)}\n`);
    let state = seed >>> 0;
    const pickInt = (max: number) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return Math.floor((state / 0x1_0000_0000) * max);
    };
    for (let trial = 0; trial < 25; trial += 1) {
      const drive = new RecordedDrive();
      const isMeme = trial % 2 === 1;
      const refCount = isMeme ? pickInt(3) : 0;
      const extraFiles = Array.from({ length: refCount }, (_, index) => ({
        path: `data/references/${String(index + 1)}.png`,
        bytes: new TextEncoder().encode(
          `ref-${String(trial)}-${String(index)}`,
        ),
      }));
      const copy = keepCopyFor({
        kind: isMeme ? "meme-image" : "audio-overview",
        artifact: `art-gen-${String(trial)}`,
        bytes: new TextEncoder().encode(`payload-${String(trial)}`),
        sourceText: `source-${String(trial)}`,
        provenance: { trial },
        extraFiles,
      });
      const kept = await driveKeep(drive).put(copy);
      const expected = mutateAndModel(drive, copy, kept.place, pickInt);
      const actual = await driveKeep(drive).check(targetOf(copy, kept.place));
      expect(actual).toEqual(expected);
    }
  });
});
