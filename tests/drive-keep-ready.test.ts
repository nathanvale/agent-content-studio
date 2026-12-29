import { describe, expect, test } from "bun:test";
import { DriveKeep } from "../src/drive/keep.ts";
import { keepCopyFor } from "../src/keep/rules.ts";
import { RecordedDrive, keepFolder } from "./support/fakes/drive.ts";

const madeUpAccount = "made-up@example.com";

const noWrite = () => Promise.reject(new Error("no write in this test"));

function driveKeep(drive: RecordedDrive): DriveKeep {
  return new DriveKeep({
    folder: keepFolder,
    account: { ok: true, value: madeUpAccount },
    gog: drive.gog,
    write: drive.write,
    stage: drive.stage,
  });
}

function keepAnswering(extra: string): DriveKeep {
  const stdout = `{"file":{"id":"${keepFolder}","name":"keep","mimeType":"application/vnd.google-apps.folder"${extra}}}`;
  return new DriveKeep({
    folder: keepFolder,
    account: { ok: true, value: madeUpAccount },
    gog: () =>
      Promise.resolve({ kind: "exited", exitCode: 0, stdout, stderr: "" }),
    write: noWrite,
    stage: new RecordedDrive().stage,
  });
}

describe("the drive Keep Adapter checks the keep-folder's write access at ready", () => {
  test("ready refuses a read-only keep-folder and accepts a writable one", async () => {
    const readOnly = new RecordedDrive({ readOnlyFolder: true });
    expect({
      readOnly: await driveKeep(readOnly).ready(),
      writable: await driveKeep(new RecordedDrive()).ready(),
      fields: readOnly.calls[0]?.[readOnly.calls[0].indexOf("--fields") + 1],
    }).toEqual({
      readOnly: {
        kind: "refused",
        cause:
          "The keep-folder Setting names a Drive folder this account can only read",
        repair:
          "Ask the folder's owner to give this account edit access, or set the keep-folder Setting to a Drive folder this account can write, then run this command again.",
        folderProblem: "read-only",
      },
      writable: { kind: "ready" },
      fields: "id,name,mimeType,trashed,capabilities/canAddChildren",
    });
  });

  test.each([
    [
      "no capabilities",
      "",
      "gog answered with no capabilities for the keep-folder",
    ],
    [
      "a non-boolean canAddChildren",
      ',"capabilities":{"canAddChildren":"true"}',
      "gog answered with a keep-folder capabilities.canAddChildren that is not true or false",
    ],
    [
      "capabilities that are not an object",
      ',"capabilities":"yes"',
      "gog answered with a keep-folder capabilities.canAddChildren that is not true or false",
    ],
  ])(
    "ready refuses %s as a parse refusal, never treating it as writable",
    async (_label, extra, cause) => {
      expect(await keepAnswering(extra).ready()).toEqual({
        kind: "refused",
        cause,
        repair:
          "Record the gog fixtures again with bun run record:drive, then update the drive gateway parser to the shape they show.",
      });
    },
  );

  test.each([
    [
      "empty capabilities, as gog 0.48.1 prints a nested false",
      ',"capabilities":{}',
    ],
    ["an explicit false", ',"capabilities":{"canAddChildren":false}'],
  ])("ready refuses %s as a read-only keep-folder", async (_label, extra) => {
    expect(await keepAnswering(extra).ready()).toMatchObject({
      kind: "refused",
      cause:
        "The keep-folder Setting names a Drive folder this account can only read",
    });
  });
  test("ready adds how to find a gog account to an unset keep-account refusal", async () => {
    const keep = new DriveKeep({
      folder: keepFolder,
      account: {
        ok: false,
        cause: "The keep-account Setting is not set",
        repair: "Set it, then run this command again.",
      },
      gog: () => Promise.reject(new Error("no gog call in this test")),
      write: noWrite,
      stage: new RecordedDrive().stage,
    });
    expect(await keep.ready()).toEqual({
      kind: "refused",
      cause: "The keep-account Setting is not set",
      repair:
        "Set it, then run this command again. gog auth list names the accounts gog has signed in; sign in one that is not there yet with gog auth add <account> --services drive --drive-scope file.",
    });
  });
  test("find without ready adds the same gog account hint to an unset keep-account refusal", async () => {
    const keep = new DriveKeep({
      folder: keepFolder,
      account: {
        ok: false,
        cause: "The keep-account Setting is not set",
        repair: "Set it, then run this command again.",
      },
      gog: () => Promise.reject(new Error("no gog call in this test")),
      write: noWrite,
      stage: new RecordedDrive().stage,
    });
    const copy = keepCopyFor({
      kind: "audio-overview",
      artifact: "art-run-ready",
      bytes: new TextEncoder().encode("made-up audio bytes"),
      sourceText: "# Made up\n",
      provenance: { sourceName: "made-up.md" },
    });
    const refusal = await keep.find(copy).then(
      () => "resolved",
      (error: unknown) =>
        error instanceof Error ? error.message : String(error),
    );
    expect(refusal).toBe(
      "The keep-account Setting is not set. Set it, then run this command again. gog auth list names the accounts gog has signed in; sign in one that is not there yet with gog auth add <account> --services drive --drive-scope file.",
    );
  });
});
