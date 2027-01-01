import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { DriveKeep } from "../src/drive/keep.ts";
import { RecordedDrive, keepFolder } from "./support/fakes/drive.ts";

const madeUpAccount = "made-up@example.com";
const memesFolder = "made-up-memes-folder-01";

function md5Of(bytes: Uint8Array): string {
  return createHash("md5").update(bytes).digest("hex");
}

function driveKeep(drive: RecordedDrive): DriveKeep {
  return new DriveKeep({
    folder: keepFolder,
    account: { ok: true, value: madeUpAccount },
    gog: drive.gog,
    write: drive.write,
    stage: drive.stage,
  });
}

describe("DriveKeep readable copy methods over scripted gog output", () => {
  test("lookReadable inspects folder metadata with shared field and searches for exact name without writing", async () => {
    const drive = new RecordedDrive();
    drive.seedFolder({
      id: memesFolder,
      name: "Beach Memes",
      parent: "root",
      shared: true,
    });
    const bytes = new TextEncoder().encode("made-up-png-bytes");
    const keep = driveKeep(drive);
    const looked = await keep.lookReadable({
      folder: memesFolder,
      fileName: "Don't panic (2026-12-24).png",
      md5: md5Of(bytes),
    });
    expect(looked).toEqual({
      kind: "ready",
      folderName: "Beach Memes",
      shared: true,
      file: { kind: "free" },
    });
    expect(drive.written).toEqual([]);
    expect(drive.calls).toEqual([
      [
        "drive",
        "get",
        memesFolder,
        "--fields",
        "id,name,mimeType,trashed,shared,driveId,capabilities/canAddChildren",
        "--json",
        "--no-input",
      ],
      [
        "drive",
        "search",
        `name = 'Don\\'t panic (2026-12-24).png' and '${memesFolder}' in parents and trashed = false`,
        "--raw-query",
        "--max",
        "100",
        "--json",
        "--no-input",
      ],
    ]);
  });

  test("putReadable uploads once with --parent and --name (never --replace), checks md5Checksum, and dedupes on rerun", async () => {
    const drive = new RecordedDrive();
    drive.seedFolder({
      id: memesFolder,
      name: "Beach Memes",
      parent: "root",
      shared: false,
    });
    const bytes = new TextEncoder().encode("made-up-png-bytes");
    const md5 = md5Of(bytes);
    const fileName = "Beach umbrella meme (2026-12-24).png";
    const keep = driveKeep(drive);

    const first = await keep.putReadable({
      folder: memesFolder,
      fileName,
      bytes,
      md5,
    });
    expect(first.fileName).toBe(fileName);
    expect(first.link).toMatch(/^https:\/\/drive\.google\.com\/file\/d\//);

    const uploads = drive.written.filter(([, verb]) => verb === "upload");
    expect(uploads.length).toBe(1);
    expect(uploads[0]).not.toContain("--replace");
    expect(uploads[0]).toContain("--parent");
    expect(uploads[0]).toContain(memesFolder);
    expect(uploads[0]).toContain(`--name=${fileName}`);

    const again = await keep.putReadable({
      folder: memesFolder,
      fileName,
      bytes,
      md5,
    });
    expect(again).toEqual(first);
    expect(drive.written.filter(([, verb]) => verb === "upload").length).toBe(
      1,
    );
  });

  test("lookReadable distinguishes same MD5 from taken by another file and refuses read-only, trashed, or missing folders", async () => {
    const drive = new RecordedDrive();
    drive.seedFolder({
      id: memesFolder,
      name: "Beach Memes",
      parent: "root",
      shared: false,
    });
    const fileName = "Beach umbrella meme (2026-12-24).png";
    const firstBytes = new TextEncoder().encode("first-picture");
    const secondBytes = new TextEncoder().encode("second-picture");
    const keep = driveKeep(drive);

    const uploaded = await keep.putReadable({
      folder: memesFolder,
      fileName,
      bytes: firstBytes,
      md5: md5Of(firstBytes),
    });

    expect(
      await keep.lookReadable({
        folder: memesFolder,
        fileName,
        md5: md5Of(firstBytes),
      }),
    ).toEqual({
      kind: "ready",
      folderName: "Beach Memes",
      shared: false,
      file: { kind: "same", id: uploaded.id, link: uploaded.link },
    });

    expect(
      await keep.lookReadable({
        folder: memesFolder,
        fileName,
        md5: md5Of(secondBytes),
      }),
    ).toEqual({
      kind: "ready",
      folderName: "Beach Memes",
      shared: false,
      file: { kind: "taken" },
    });

    const missing = await keep.lookReadable({
      folder: "made-up-missing-folder",
      fileName,
      md5: md5Of(firstBytes),
    });
    expect(missing.kind).toBe("refused");

    drive.seedFolder({
      id: "made-up-readonly-folder",
      name: "Read Only",
      parent: "root",
      canAddChildren: false,
    });
    const readOnly = await keep.lookReadable({
      folder: "made-up-readonly-folder",
      fileName,
      md5: md5Of(firstBytes),
    });
    expect(readOnly.kind).toBe("refused");

    drive.seedFolder({
      id: "made-up-binned-folder",
      name: "Binned",
      parent: "root",
      trashed: true,
    });
    const binned = await keep.lookReadable({
      folder: "made-up-binned-folder",
      fileName,
      md5: md5Of(firstBytes),
    });
    expect(binned.kind).toBe("refused");
  });

  const fileName = "Beach umbrella meme (2026-12-24).png";
  const bytes = new TextEncoder().encode("made-up-png-bytes");
  const target = { folder: memesFolder, fileName, bytes, md5: md5Of(bytes) };
  const withFolder = (drive: RecordedDrive) => {
    drive.seedFolder({ id: memesFolder, name: "Beach Memes", parent: "root" });
    return driveKeep(drive);
  };
  const uploadsIn = (drive: RecordedDrive) =>
    drive.written.filter(([, verb]) => verb === "upload").length;

  test("a name that starts with a dash is uploaded under that name", async () => {
    const drive = new RecordedDrive();
    const dashed = "-40 and still smiling (2026-12-24).png";
    const put = await withFolder(drive).putReadable({
      ...target,
      fileName: dashed,
    });
    expect(drive.entries.get(put.id)?.name).toBe(dashed);
  });

  test("an uploaded copy is found by its ID while search still misses it, and only while it is the same picture, named and live", async () => {
    const drive = new RecordedDrive();
    const keep = withFolder(drive);
    const put = await keep.putReadable(target);
    const notListedYet = new RecordedDrive();
    const lagging = new DriveKeep({
      folder: keepFolder,
      account: { ok: true, value: madeUpAccount },
      gog: (args) =>
        args.includes("search") ? notListedYet.gog(args) : drive.gog(args),
      write: drive.write,
      stage: drive.stage,
    });
    const kindOf = async (id?: string) => {
      const looked = await lagging.lookReadable({
        folder: memesFolder,
        fileName,
        md5: target.md5,
        ...(id === undefined ? {} : { id }),
      });
      return looked.kind === "ready" ? looked.file.kind : looked.kind;
    };
    expect(await kindOf()).toBe("free");
    expect(await kindOf(put.id)).toBe("same");
    const entry = drive.entries.get(put.id);
    if (entry === undefined) throw new Error("The upload left no entry.");
    const { md5 } = entry;
    entry.trashed = true;
    expect(await kindOf(put.id)).toBe("free");
    entry.trashed = false;
    entry.name = "Renamed by its owner.png";
    expect(await kindOf(put.id)).toBe("free");
    entry.name = fileName;
    entry.md5 = md5Of(new TextEncoder().encode("another picture"));
    expect(await kindOf(put.id)).toBe("free");
    entry.md5 = md5;
    expect(await kindOf(put.id)).toBe("same");
  });

  test("a folder with the same name counts as taken, and put uploads nothing over it", async () => {
    const drive = new RecordedDrive();
    const keep = withFolder(drive);
    drive.seedFolder({
      id: "made-up-same-name",
      name: fileName,
      parent: memesFolder,
    });
    expect(await keep.lookReadable(target)).toMatchObject({
      file: { kind: "taken" },
    });
    const failed = await keep
      .putReadable(target)
      .catch((error: unknown) => error);
    expect(String(failed)).toContain("already taken");
    expect(uploadsIn(drive)).toBe(0);
  });

  test("an upload that Drive holds with other bytes is refused, and points to a fresh Plan", async () => {
    const drive = new RecordedDrive({ wrongMd5For: [fileName] });
    const failed = await withFolder(drive)
      .putReadable(target)
      .catch((error: unknown) => error);
    expect(String(failed)).toContain("md5Checksum");
    expect(String(failed)).toContain("artifact promote plan");
    expect(String(failed)).not.toContain("uploads that file again");
  });

  test("an upload Drive gives no MD5 for yet says to run the same command, and never to delete the file", async () => {
    const failed = await withFolder(new RecordedDrive({ omitMd5: true }))
      .putReadable(target)
      .catch((error: unknown) => error);
    expect(String(failed)).toContain("Run the same artifact promote command");
    expect(String(failed)).not.toContain("delete");
  });

  test("a folder in a shared drive counts as one other people can see", async () => {
    const drive = new RecordedDrive();
    const keep = driveKeep(drive);
    drive.seedFolder({
      id: memesFolder,
      name: "Beach Memes",
      parent: "root",
      driveId: "made-up-shared-drive",
    });
    expect(await keep.lookReadable(target)).toMatchObject({ shared: true });
  });
});
