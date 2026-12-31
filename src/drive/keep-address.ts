import type { KeepAddressAnswer, KeepAddressTarget } from "../keep/rules.ts";
import {
  baseOf,
  findCopyFolder,
  listFolderEntries,
  parentOf,
} from "./keep-read.ts";
import type { DriveFolderEntries, DriveRead } from "./keep-read.ts";

const manifestPath = "manifest-sha256.txt";

type Listed =
  | { readonly ok: true; readonly children: DriveFolderEntries }
  | { readonly ok: false; readonly cause: string };

function notFound(cause: string): KeepAddressAnswer {
  return { kind: "not-found", cause };
}

function onlyLive(
  children: DriveFolderEntries,
  name: string,
  folder: boolean,
): string | undefined {
  const [first, ...others] = children.live.filter(
    (item) => item.folder === folder && item.name === name,
  );
  return others.length === 0 ? first?.id : undefined;
}

async function listParent(
  reader: DriveRead,
  children: DriveFolderEntries,
  path: string,
): Promise<Listed> {
  let current: Listed = { ok: true, children };
  for (const name of parentOf(path).split("/")) {
    if (name === "" || !current.ok) continue;
    const id = onlyLive(current.children, name, true);
    current =
      id === undefined
        ? {
            ok: false,
            cause: `Drive did not list one folder ${name} in the copy`,
          }
        : await listFolderEntries(reader, id);
  }
  return current;
}

export async function driveCopyAddress(
  reader: DriveRead,
  { contentHash, place, path }: KeepAddressTarget,
): Promise<KeepAddressAnswer> {
  const found = await findCopyFolder(reader, contentHash, place);
  if (found.kind === "not-checked") return notFound(found.cause);
  if (found.kind !== "found")
    return notFound("Drive did not list the copy outside its bin");
  const bag = await listFolderEntries(reader, found.bag.id);
  if (!bag.ok) return notFound(bag.cause);
  if (onlyLive(bag.children, manifestPath, false) === undefined)
    return notFound("Drive did not list a finished copy");
  const parent = await listParent(reader, bag.children, path);
  if (!parent.ok) return notFound(parent.cause);
  const id = onlyLive(parent.children, baseOf(path), false);
  return id === undefined
    ? notFound(`Drive did not list one ${path} in the copy`)
    : {
        kind: "found",
        link: `https://drive.google.com/file/d/${encodeURIComponent(id)}/view`,
      };
}
