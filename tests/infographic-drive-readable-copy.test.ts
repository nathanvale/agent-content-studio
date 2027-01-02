import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { DriveKeep } from "../src/drive/keep.ts";
import type { ReadableFolderSetting } from "../src/keep/rules.ts";
import { RecordedDrive, keepFolder } from "./support/fakes/drive.ts";

const madeUpAccount = "made-up@example.com";
const folderId = "made-up-infographics-folder-01";
const fileName = "Tides infographic (2026-12-24).png";
const bytes = new TextEncoder().encode("made-up-infographic-bytes");

function md5Of(data: Uint8Array): string {
  return createHash("md5").update(data).digest("hex");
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

describe("DriveKeep readable copy refusals name the configured folder Setting", () => {
  test.each([
    ["infographics-folder" as const, "infographics-folder", "memes-folder"],
    [undefined, "memes-folder", "infographics-folder"],
  ] as const)(
    "setting %s names %s and never %s in every folder refusal",
    async (setting:
      | ReadableFolderSetting
      | undefined, expected: string, forbidden: string) => {
      const drive = new RecordedDrive();
      const keep = driveKeep(drive);
      const md5 = md5Of(bytes);
      const withSetting = setting === undefined ? {} : { setting };

      const missing = await keep.lookReadable({
        folder: "made-up-missing-folder",
        fileName,
        md5,
        ...withSetting,
      });
      expect(missing.kind).toBe("refused");
      if (missing.kind === "refused") {
        expect(missing.cause).toContain(expected);
        expect(missing.repair).toContain(expected);
        expect(missing.cause).not.toContain(forbidden);
        expect(missing.repair).not.toContain(forbidden);
      }

      drive.seedFolder({
        id: "made-up-readonly-folder",
        name: "Read Only",
        parent: "root",
        canAddChildren: false,
      });
      const readOnly = await keep.lookReadable({
        folder: "made-up-readonly-folder",
        fileName,
        md5,
        ...withSetting,
      });
      expect(readOnly.kind).toBe("refused");
      if (readOnly.kind === "refused") {
        expect(readOnly.cause).toContain(expected);
        expect(readOnly.repair).toContain(expected);
        expect(readOnly.cause).not.toContain(forbidden);
        expect(readOnly.repair).not.toContain(forbidden);
      }

      drive.seedFolder({
        id: "made-up-binned-folder",
        name: "Binned",
        parent: "root",
        trashed: true,
      });
      const binned = await keep.lookReadable({
        folder: "made-up-binned-folder",
        fileName,
        md5,
        ...withSetting,
      });
      expect(binned.kind).toBe("refused");
      if (binned.kind === "refused") {
        expect(binned.cause).toContain(expected);
        expect(binned.repair).toContain(expected);
        expect(binned.cause).not.toContain(forbidden);
        expect(binned.repair).not.toContain(forbidden);
      }

      drive.entries.set("made-up-not-a-folder", {
        id: "made-up-not-a-folder",
        name: "Not a folder.png",
        parent: "root",
        folder: false,
        trashed: false,
        canAddChildren: true,
        md5,
      });
      const notFolder = await keep.lookReadable({
        folder: "made-up-not-a-folder",
        fileName,
        md5,
        ...withSetting,
      });
      expect(notFolder.kind).toBe("refused");
      if (notFolder.kind === "refused") {
        expect(notFolder.cause).toContain(expected);
        expect(notFolder.repair).toContain(expected);
        expect(notFolder.cause).not.toContain(forbidden);
        expect(notFolder.repair).not.toContain(forbidden);
      }

      const damagedDrive = new RecordedDrive({ wrongMd5For: [fileName] });
      damagedDrive.seedFolder({
        id: folderId,
        name: "Tide Infographics",
        parent: "root",
      });
      const damaged = await driveKeep(damagedDrive)
        .putReadable({
          folder: folderId,
          fileName,
          bytes,
          md5,
          ...withSetting,
        })
        .catch((error: unknown) => String(error));
      expect(damaged).toContain(
        `damaged file from your ${expected.replace("-", " ")} yourself`,
      );
      expect(damaged).not.toContain(forbidden);
    },
  );
});
