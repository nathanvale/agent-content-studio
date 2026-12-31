import type { KeepAddressAnswer, KeepAddressTarget } from "../keep/rules.ts";
import {
  baseOf,
  findCopyFolder,
  listFolderEntries,
  parentOf,
} from "./keep-read.ts";
import type { DriveFolderEntries, DriveRead } from "./keep-read.ts";

const manifestPath = "manifest-sha256.txt";
const lookByHand = "Look for the copy in your Keep folder in Drive.";

type Listed =
  | { readonly ok: true; readonly children: DriveFolderEntries }
  | { readonly ok: false; readonly cause: string; readonly repair: string };

function notFound(cause: string): KeepAddressAnswer {
  return { kind: "not-found", cause, repair: lookByHand };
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
            cause: `The Keep copy has no single folder ${name}`,
            repair: lookByHand,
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
  if (found.kind === "not-checked")
    return { kind: "not-found", cause: found.cause, repair: found.repair };
  if (found.kind !== "found")
    return notFound("Drive holds no such Keep copy outside its bin");
  const bag = await listFolderEntries(reader, found.bag.id);
  if (!bag.ok)
    return { kind: "not-found", cause: bag.cause, repair: bag.repair };
  if (onlyLive(bag.children, manifestPath, false) === undefined)
    return notFound("The Keep copy in Drive is not finished");
  const parent = await listParent(reader, bag.children, path);
  if (!parent.ok)
    return { kind: "not-found", cause: parent.cause, repair: parent.repair };
  const id = onlyLive(parent.children, baseOf(path), false);
  return id === undefined
    ? notFound(`The Keep copy has no single ${path}`)
    : {
        kind: "found",
        link: `https://drive.google.com/file/d/${encodeURIComponent(id)}/view`,
      };
}
