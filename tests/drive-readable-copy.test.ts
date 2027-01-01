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
        "id,name,mimeType,trashed,shared,capabilities/canAddChildren",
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
    expect(uploads[0]).toContain("--name");
    expect(uploads[0]).toContain(fileName);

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
      file: { kind: "same", link: uploaded.link },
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
});
