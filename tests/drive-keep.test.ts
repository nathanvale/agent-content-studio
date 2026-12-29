import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { DriveKeep } from "../src/drive/keep.ts";
import { keepCopyFor } from "../src/keep/rules.ts";
import { keepContract } from "./support/contracts/other-ports.ts";
import { RecordedDrive, keepFolder } from "./support/fakes/drive.ts";
import { makePreview, skeleton } from "./support/skeleton.ts";
import { gogAgain } from "./support/fakes/drive.ts";

function driveKeep(drive: RecordedDrive, folder = keepFolder): DriveKeep {
  return new DriveKeep({
    folder,
    account: { ok: true, value: madeUpAccount },
    gog: drive.gog,
    write: drive.write,
    stage: drive.stage,
  });
}

const madeUpAccount = "made-up@example.com";

const noWrite = () => Promise.reject(new Error("no write in this test"));

function madeUpCopy(artifact = "art-run-drive") {
  return keepCopyFor({
    kind: "audio-overview",
    artifact,
    bytes: new TextEncoder().encode("made-up audio bytes"),
    sourceText: "# Made up\n",
    provenance: { sourceName: "made-up.md" },
  });
}

function byPath(left: { path: string }, right: { path: string }): number {
  return left.path < right.path ? -1 : left.path > right.path ? 1 : 0;
}

function refusalOf(pending: Promise<unknown>): Promise<string> {
  return pending.then(
    () => "no refusal",
    (error: unknown) =>
      error instanceof Error ? error.message : String(error),
  );
}

function md5Of(bytes: Uint8Array): string {
  return createHash("md5").update(bytes).digest("hex");
}

keepContract(
  `drive over ${RecordedDrive.provisional ? "provisional" : "recorded"} gog ${RecordedDrive.version} output`,
  () => driveKeep(new RecordedDrive()),
);

describe(`the drive Keep Adapter over ${RecordedDrive.provisional ? "provisional" : "recorded"} gog output`, () => {
  test("it keeps a BagIt bag in the keep-folder, and every file's md5Checksum on Drive matches the local MD5", async () => {
    const drive = new RecordedDrive();
    const copy = madeUpCopy();
    const kept = await driveKeep(drive).put(copy);
    const bag = [...drive.entries.values()].find(
      (entry) => entry.name === copy.contentHash,
    );
    const data = [...drive.entries.values()].find(
      (entry) => entry.name === "data" && entry.parent === bag?.id,
    );
    const onDrive = [...drive.entries.values()]
      .filter((entry) => !entry.folder)
      .map((entry) => ({
        path: entry.parent === data?.id ? `data/${entry.name}` : entry.name,
        md5: entry.md5,
        inBag: entry.parent === bag?.id || entry.parent === data?.id,
      }))
      .sort(byPath);
    expect({ kept, bagParent: bag?.parent, onDrive }).toEqual({
      kept: {
        name: copy.contentHash,
        contentHash: copy.contentHash,
        place: bag?.id ?? "",
      },
      bagParent: keepFolder,
      onDrive: copy.files
        .map((file) => ({
          path: file.path,
          md5: md5Of(file.bytes),
          inBag: true,
        }))
        .sort(byPath),
    });
    const uploads = drive.calls.filter(([, verb]) => verb === "upload");
    const lastUpload = drive.calls.lastIndexOf(uploads.at(-1) ?? []);
    const writeVerbs = new Set(["mkdir", "upload", "rename"]);
    expect({
      lastUploaded: uploads.at(-1)?.at(-3),
      afterIt: drive.calls.slice(lastUpload).map(([, verb]) => verb),
      released: drive.released.length,
      writesOnWriteChannel:
        drive.written.length > 0 &&
        drive.written.every(([, verb]) => writeVerbs.has(verb ?? "")) &&
        drive.calls.filter(([, verb]) => writeVerbs.has(verb ?? "")).length ===
          drive.written.length,
    }).toEqual({
      lastUploaded: "manifest-sha256.txt.pending",
      afterIt: ["upload", "get", "rename"],
      released: 1,
      writesOnWriteChannel: true,
    });
  });

  test("a Drive md5Checksum that differs from the local MD5 is refused, the bag is not kept even when its manifest comes first, and a later put replaces that file", async () => {
    const wrong = new RecordedDrive({ wrongMd5For: ["audio.m4a"] });
    const made = madeUpCopy();
    const copy = { ...made, files: [...made.files].reverse() };
    const keep = driveKeep(wrong);
    expect(await refusalOf(keep.put(copy))).toMatch(
      /Drive's md5Checksum for data\/audio\.m4a is f{32}, and the local copy's MD5 is [0-9a-f]{32}\. Run the same artifact promote command again/,
    );
    expect(await keep.find(copy)).toBeUndefined();
    wrong.heal();
    const before = wrong.calls.length;
    const kept = await keep.put(copy);
    expect({
      name: kept.name,
      contentHash: kept.contentHash,
      hasPlace: kept.place.length > 0,
    }).toEqual({
      name: copy.contentHash,
      contentHash: copy.contentHash,
      hasPlace: true,
    });
    expect({
      again: wrong.calls
        .slice(before)
        .filter(([, verb]) => verb === "upload")
        .map((call) => [
          call[3],
          call[3] === "--replace"
            ? String(call.at(-3)?.startsWith("made-up-file-"))
            : call.at(-3),
        ]),
      released: wrong.released.length,
    }).toEqual({
      again: [
        ["--replace", "true"],
        ["--parent", "bagit.txt"],
        ["--parent", "manifest-sha256.txt.pending"],
      ],
      released: 2,
    });
  });

  test("a manifest whose Drive md5Checksum differs stays pending, so the bag is not kept, and the next put replaces it and only then names it", async () => {
    const drive = new RecordedDrive({
      wrongMd5For: ["manifest-sha256.txt.pending"],
    });
    const copy = madeUpCopy();
    expect(await refusalOf(driveKeep(drive).put(copy))).toMatch(
      /^Drive's md5Checksum for manifest-sha256\.txt is f{32}/,
    );
    const names = () =>
      [...drive.entries.values()]
        .filter((entry) => entry.name.startsWith("manifest"))
        .map((entry) => entry.name);
    expect({
      found: await driveKeep(drive).find(copy),
      names: names(),
    }).toEqual({ found: undefined, names: ["manifest-sha256.txt.pending"] });
    drive.heal();
    const before = drive.calls.length;
    const kept = await driveKeep(drive).put(copy);
    expect({
      found: await driveKeep(drive).find(copy),
      names: names(),
      writes: drive.calls
        .slice(before)
        .filter(([, verb]) => verb === "upload" || verb === "rename")
        .map(([, verb, , flag]) => `${verb ?? ""} ${flag ?? ""}`),
    }).toEqual({
      found: kept,
      names: ["manifest-sha256.txt"],
      writes: ["upload --replace", "rename manifest-sha256.txt"],
    });
  });

  test("a rate-limited md5Checksum check of the manifest leaves it pending, and the next put checks it and names it without uploading it again", async () => {
    const drive = new RecordedDrive({
      rateLimitGetsOf: ["manifest-sha256.txt.pending"],
    });
    const copy = madeUpCopy();
    expect(await refusalOf(driveKeep(drive).put(copy))).toMatch(
      /^Drive rate limited the Keep Port/,
    );
    expect(await driveKeep(drive).find(copy)).toBeUndefined();
    const before = drive.calls.length;
    const kept = await driveKeep(drive).put(copy);
    expect({
      found: await driveKeep(drive).find(copy),
      writes: drive.calls
        .slice(before)
        .filter(([, verb]) => verb === "upload" || verb === "rename")
        .map(([, verb]) => verb),
    }).toEqual({
      found: kept,
      writes: ["rename"],
    });
  });

  test("a trashed finished bag, or a bag whose manifest is trashed, is refused and leaves Drive unchanged", async () => {
    const drive = new RecordedDrive();
    const copy = madeUpCopy();
    await driveKeep(drive).put(copy);
    const writesBefore = drive.writes.length;
    for (const entry of drive.entries.values())
      if (entry.name === copy.contentHash) entry.trashed = true;
    const trashedBag = await refusalOf(driveKeep(drive).find(copy));
    const putTrashedBag = await refusalOf(driveKeep(drive).put(copy));
    for (const entry of drive.entries.values())
      if (entry.name === copy.contentHash) entry.trashed = false;
    for (const entry of drive.entries.values())
      if (entry.name === "manifest-sha256.txt") entry.trashed = true;
    const trashedManifest = await refusalOf(driveKeep(drive).find(copy));
    expect(trashedBag).toMatch(/in Drive's bin/);
    expect(putTrashedBag).toMatch(/in Drive's bin/);
    expect(trashedManifest).toMatch(/manifest-sha256\.txt.*in Drive's bin/);
    expect(drive.writes.length).toBe(writesBefore);
  });

  test("keeping the same copy again changes nothing on Drive", async () => {
    const drive = new RecordedDrive();
    const keep = driveKeep(drive);
    const copy = madeUpCopy();
    const first = await keep.put(copy);
    const writes = drive.writes.length;
    const before = drive.calls.length;
    const again = await driveKeep(drive).put(madeUpCopy());
    expect({
      again,
      writesAfter: drive.writes.length,
      askedOnlyReads: drive.calls
        .slice(before)
        .every(([, verb]) => verb === "search" || verb === "get"),
    }).toEqual({
      again: first,
      writesAfter: writes,
      askedOnlyReads: true,
    });
  });

  test("a rate-limited upload leaves the copy not kept, and the next put finishes it without uploading a kept file again", async () => {
    const drive = new RecordedDrive({ rateLimitUploads: [3] });
    const copy = madeUpCopy();
    expect(await refusalOf(driveKeep(drive).put(copy))).toMatch(
      /Drive rate limited the Keep Port \(Error: googleapi: Error 429: Rate Limit Exceeded, rateLimitExceeded\)\. Wait a minute, then run the same artifact promote command again/,
    );
    expect(await driveKeep(drive).find(copy)).toBeUndefined();
    const kept = await driveKeep(drive).put(copy);
    const uploaded = drive.calls
      .filter(([, verb]) => verb === "upload")
      .map((call) => call.at(-3));
    expect({
      kept: {
        name: kept.name,
        contentHash: kept.contentHash,
        hasPlace: kept.place.length > 0,
      },
      found: await driveKeep(drive).find(copy),
      uploaded,
      bags: [...drive.entries.values()].filter(
        (entry) => entry.name === copy.contentHash,
      ).length,
    }).toEqual({
      kept: {
        name: copy.contentHash,
        contentHash: copy.contentHash,
        hasPlace: true,
      },
      found: kept,
      uploaded: [
        "bagit.txt",
        "audio.m4a",
        "provenance.json",
        "provenance.json",
        "source.md",
        "manifest-sha256.txt.pending",
      ],
      bags: 1,
    });
  });

  test("gog without its OAuth client is refused with the gog auth credentials repair, by ready and by put", async () => {
    const drive = new RecordedDrive({ signedOut: true });
    const keep = driveKeep(drive);
    const repair = `Give gog its OAuth client with gog auth credentials <the OAuth client ID JSON file>, then sign in. ${gogAgain} Then run this command again.`;
    expect(await keep.ready()).toEqual({
      kind: "refused",
      cause:
        "gog is not signed in to Drive (OAuth client credentials missing (OAuth client ID JSON))",
      repair,
    });
    expect(await refusalOf(keep.put(madeUpCopy()))).toContain(repair);
  });

  test("every gog call names the keep-account, so gog with several accounts and no default still answers", async () => {
    const drive = new RecordedDrive();
    await driveKeep(drive).put(madeUpCopy());
    expect({
      calls: drive.calls.length > 0,
      accounts: [...new Set(drive.accounts)],
      unnamed: drive.accounts.length - drive.calls.length,
    }).toEqual({ calls: true, accounts: [madeUpAccount], unnamed: 0 });
  });

  test("ready refuses a keep-folder that Drive does not have, and accepts the made-up keep-folder", async () => {
    const drive = new RecordedDrive();
    const missing = driveKeep(drive, "made-up-missing-01");
    expect([await missing.ready(), await driveKeep(drive).ready()]).toEqual([
      {
        kind: "refused",
        cause:
          "Drive has no folder with the keep-folder Setting's ID (Google API error (404 notFound): File not found: made-up-missing-01)",
        repair:
          "Set the keep-folder Setting to the ID of a Drive folder this gog account can write, then run this command again.",
        folderProblem: "missing",
      },
      { kind: "ready" },
    ]);
  });

  test("it declares a SHA-256 content hash, an MD5 checksum against Drive and a BagIt bag", () => {
    expect(driveKeep(new RecordedDrive()).capabilities).toEqual({
      keep: "drive",
      contentHash: "sha256",
      checksum: "md5",
      bagIt: true,
    });
  });

  test.each([
    {
      exit: {
        kind: "exited",
        exitCode: 6,
        stdout: "",
        stderr: "made-up denial\n",
      },
      cause:
        "The Keep Port cannot reach Drive (Drive denied the request: made-up denial)",
    },
    {
      exit: { kind: "timed-out" },
      cause:
        "The Keep Port cannot reach Drive (gog did not finish within its time limit)",
    },
    {
      exit: {
        kind: "exited",
        exitCode: 1,
        stdout: "",
        stderr: "made-up failure\nsecond line\n",
      },
      cause: "The Keep Port cannot reach Drive (gog exited 1: made-up failure)",
    },
    {
      exit: { kind: "exited", exitCode: 0, stdout: "not json", stderr: "" },
      cause:
        "The Keep Port cannot reach Drive (gog answered with output that is not JSON)",
    },
  ] as const)(
    "ready refuses with its cause: $cause",
    async ({ exit, cause }) => {
      const keep = new DriveKeep({
        folder: keepFolder,
        account: { ok: true, value: madeUpAccount },
        gog: () => Promise.resolve(exit),
        write: noWrite,
        stage: new RecordedDrive().stage,
      });
      expect(await keep.ready()).toEqual({
        kind: "refused",
        cause,
        repair:
          "Wait a minute, check that gog works from a terminal, then run this command again.",
      });
    },
  );

  test("ready refuses a keep-folder that names a file, not a folder", async () => {
    const drive = new RecordedDrive();
    drive.entries.set("made-up-file-99", {
      id: "made-up-file-99",
      name: "made-up.txt",
      parent: keepFolder,
      folder: false,
      md5: "0".repeat(32),
    });
    const keep = driveKeep(drive, "made-up-file-99");
    expect(await keep.ready()).toEqual({
      kind: "refused",
      cause: "The keep-folder Setting names a Drive item that is not a folder",
      repair:
        "Set the keep-folder Setting to the ID of a Drive folder this gog account can write, then run this command again.",
      folderProblem: "not-folder",
    });
  });

  test("output that is not the recorded shape is refused with the record-again repair", async () => {
    const keep = new DriveKeep({
      folder: keepFolder,
      account: { ok: true, value: madeUpAccount },
      gog: () =>
        Promise.resolve({
          kind: "exited",
          exitCode: 0,
          stdout: '{"files":[{"name":3}]}',
          stderr: "",
        }),
      write: noWrite,
      stage: new RecordedDrive().stage,
    });
    expect(await refusalOf(keep.find(madeUpCopy()))).toContain(
      "gog listed a Drive item without a text id and name, or with a malformed md5Checksum. Record the gog fixtures again with bun run record:drive",
    );
  });
});

describe("artifact promote with the drive Keep Adapter", () => {
  test("a rate-limited Drive leaves promote unconfirmed, and the next promote finishes it", async () => {
    const drive = new RecordedDrive({ rateLimitUploads: [2] });
    const studio = skeleton({ keepPort: driveKeep(drive) });
    try {
      const key = await makePreview(studio, "run-drive");
      expect(await studio.run(["artifact", "promote", key])).toMatchObject({
        causeCode: "DOMAIN_CHANGE_UNCONFIRMED",
        transactionState: "unknown",
      });
      expect(await studio.run(["artifact", "promote", key])).toMatchObject({
        causeCode: "SUCCESS_COMPLETED",
      });
      expect(
        [...drive.entries.values()].filter(
          (entry) => entry.name === "manifest-sha256.txt",
        ).length,
      ).toBe(1);
    } finally {
      rmSync(studio.home, { recursive: true });
    }
  });

  test("promoting the same Preview again from another user state reaches the Keep Port and changes nothing on Drive", async () => {
    const drive = new RecordedDrive();
    const first = skeleton({ keepPort: driveKeep(drive) });
    const again = skeleton({ keepPort: driveKeep(drive) });
    try {
      for (const studio of [first, again]) {
        const key = await makePreview(studio, "run-drive-same");
        const writes = drive.writes.length;
        const asked = drive.calls.length;
        expect(await studio.run(["artifact", "promote", key])).toMatchObject({
          causeCode: "SUCCESS_COMPLETED",
        });
        if (studio === again)
          expect({
            writes: drive.writes.length - writes,
            reachedKeep: drive.calls.length > asked,
          }).toEqual({ writes: 0, reachedKeep: true });
      }
    } finally {
      rmSync(first.home, { recursive: true });
      rmSync(again.home, { recursive: true });
    }
  });

  test("gog not signed in refuses promote with the sign-in repair before any Studio Job", async () => {
    const studio = skeleton({
      keepPort: driveKeep(new RecordedDrive({ signedOut: true })),
    });
    try {
      const key = await makePreview(studio, "run-drive-out");
      expect(await studio.run(["artifact", "promote", key])).toMatchObject({
        causeCode: "DOMAIN_KEEP_REFUSED",
        exitCode: 3,
        message: `gog is not signed in to Drive (OAuth client credentials missing (OAuth client ID JSON)). Give gog its OAuth client with gog auth credentials <the OAuth client ID JSON file>, then sign in. ${gogAgain} Then run this command again.`,
      });
      expect(studio.fakes.studio.created.length).toBe(1);
    } finally {
      rmSync(studio.home, { recursive: true });
    }
  });
});
