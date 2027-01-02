import type {
  KeepCopy,
  ReadableCopyState,
  ReadableLookAnswer,
  ReadableLookTarget,
  ReadablePutAnswer,
  ReadablePutTarget,
} from "../keep/rules.ts";
import type { Parsed } from "../pack/rules.ts";
import {
  driveCommandItems,
  findDriveItems,
  readDriveItem,
} from "./keep-read.ts";
import type { DriveRead } from "./keep-read.ts";
import { decideContent, decideReadableFolder, decodeDrive } from "./rules.ts";

type GogExit = Parameters<typeof decodeDrive>[0];

type Staged = {
  readonly paths: ReadonlyMap<string, string>;
  release(): Promise<void>;
};

type DriveReadableTools = DriveRead & {
  readonly account: Parsed<string>;
  write(args: readonly string[]): Promise<GogExit>;
  stage(files: KeepCopy["files"]): Promise<Staged>;
};

const rerun = "the same artifact promote command";
const folderFields =
  "id,name,mimeType,trashed,shared,driveId,capabilities/canAddChildren";
const fileMd5Fields = "id,name,mimeType,md5Checksum,trashed";
const uploadedMd5Fields = "id,name,mimeType,md5Checksum";

function fileLinkOf(id: string): string {
  return `https://drive.google.com/file/d/${encodeURIComponent(id)}/view`;
}

function sameFile(id: string): ReadableCopyState {
  return { kind: "same", id, link: fileLinkOf(id) };
}

function escapeDriveQueryText(text: string): string {
  return text.replaceAll("\\", "\\\\").replaceAll("'", "\\'");
}

function refusedWith(cause: string, repair: string): Error {
  return new Error(`${cause}. ${repair}`);
}

type Inspected =
  | { readonly ok: true; readonly file: ReadableCopyState }
  | { readonly ok: false; readonly cause: string; readonly repair: string };

async function inspectUploadedCopy(
  reader: DriveRead,
  target: ReadableLookTarget,
  id: string,
): Promise<Inspected | undefined> {
  const uploaded = await readDriveItem(reader, id, fileMd5Fields);
  if (uploaded.kind === "error")
    return { ok: false, cause: uploaded.cause, repair: uploaded.repair };
  return uploaded.kind === "found" &&
    uploaded.item.trashed !== true &&
    uploaded.item.name === target.fileName &&
    uploaded.item.md5 === target.md5
    ? { ok: true, file: sameFile(uploaded.item.id) }
    : undefined;
}

async function inspectExistingName(
  reader: DriveRead,
  target: ReadableLookTarget,
): Promise<Inspected> {
  const query = `name = '${escapeDriveQueryText(target.fileName)}' and '${target.folder}' in parents and trashed = false`;
  const listed = await findDriveItems(reader, query);
  if (!listed.ok)
    return { ok: false, cause: listed.cause, repair: listed.repair };
  const exact = listed.items.filter((item) => item.name === target.fileName);
  if (exact.length === 0) return { ok: true, file: { kind: "free" } };
  let liveCount = 0;
  for (const match of exact) {
    if (match.folder) {
      liveCount += 1;
      continue;
    }
    const got = await readDriveItem(reader, match.id, fileMd5Fields);
    if (got.kind === "missing") continue;
    if (got.kind === "error")
      return { ok: false, cause: got.cause, repair: got.repair };
    if (got.item.trashed === true) continue;
    liveCount += 1;
    if (!got.item.folder && got.item.md5 === target.md5)
      return {
        ok: true,
        file: sameFile(got.item.id),
      };
  }
  return {
    ok: true,
    file: liveCount > 0 ? { kind: "taken" } : { kind: "free" },
  };
}

export async function lookDriveReadable(
  reader: DriveRead,
  target: ReadableLookTarget,
): Promise<ReadableLookAnswer> {
  const setting = target.setting ?? "memes-folder";
  const got = await readDriveItem(reader, target.folder, folderFields);
  if (got.kind === "missing")
    return {
      kind: "refused",
      cause: `Drive has no folder with the ${setting} Setting's ID`,
      repair: `Set the ${setting} Setting to the ID of a live Drive folder this account can write, then run this command again.`,
    };
  if (got.kind === "error")
    return { kind: "refused", cause: got.cause, repair: got.repair };
  const folder = decideReadableFolder(got.item, setting);
  if (!folder.ok)
    return { kind: "refused", cause: folder.cause, repair: folder.repair };
  const uploaded =
    target.id === undefined
      ? undefined
      : await inspectUploadedCopy(reader, target, target.id);
  const file = uploaded ?? (await inspectExistingName(reader, target));
  if (!file.ok)
    return { kind: "refused", cause: file.cause, repair: file.repair };
  return {
    kind: "ready",
    folderName: folder.value.name,
    shared: folder.value.shared,
    file: file.file,
  };
}

export async function putDriveReadable(
  tools: DriveReadableTools,
  target: ReadablePutTarget,
): Promise<ReadablePutAnswer> {
  const setting = target.setting ?? "memes-folder";
  const looked = await lookDriveReadable(tools, {
    folder: target.folder,
    fileName: target.fileName,
    md5: target.md5,
    setting,
  });
  if (looked.kind === "refused") throw refusedWith(looked.cause, looked.repair);
  if (looked.file.kind === "same")
    return {
      id: looked.file.id,
      fileName: target.fileName,
      link: looked.file.link,
    };
  if (looked.file.kind === "taken")
    throw refusedWith(
      `${target.fileName} is already taken by another item in ${looked.folderName}`,
      "Run artifact promote plan again to get the next free name",
    );
  const staged = await tools.stage([
    { path: "image.png", bytes: target.bytes },
  ]);
  try {
    const local = staged.paths.get("image.png");
    if (local === undefined)
      throw refusedWith(
        `The readable copy ${target.fileName} staged no local file`,
        `Run ${rerun} again`,
      );
    const [uploaded] = await driveCommandItems(
      tools.account,
      (full) => tools.write(full),
      [
        "drive",
        "upload",
        local,
        "--parent",
        target.folder,
        `--name=${target.fileName}`,
      ],
      { rerun, folderSetting: setting },
    );
    if (uploaded === undefined)
      throw refusedWith(
        `gog uploaded ${target.fileName} and named no Drive ID for it`,
        `Run ${rerun} again`,
      );
    const got = await readDriveItem(tools, uploaded.id, uploadedMd5Fields);
    if (got.kind === "error") throw refusedWith(got.cause, got.repair);
    const checked =
      got.kind === "found" ? got.item : { ...uploaded, md5: undefined };
    const verdict = decideContent(target.fileName, target.md5, checked);
    if (!verdict.ok)
      throw refusedWith(
        verdict.cause,
        checked.md5 === undefined
          ? `Run ${rerun} again; it checks the uploaded file first`
          : `Run artifact promote plan again to save it under the next free name, then delete the damaged file from your ${setting.replace("-", " ")} yourself`,
      );
    return {
      id: checked.id,
      fileName: target.fileName,
      link: fileLinkOf(checked.id),
    };
  } finally {
    await staged.release();
  }
}
