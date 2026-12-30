import type { KeepBinAnswer, KeepBinTarget } from "../keep/rules.ts";
import { sha256TextOf } from "../pack/rules.ts";
import { removeKeepAccount } from "../shared/account-text.ts";
import {
  findDriveItems,
  notInstalled,
  notStartedRepair,
  readDriveItem,
  signInRepair,
  withAccountRepair,
} from "./keep-read.ts";
import type { DriveRead } from "./keep-read.ts";
import { decodeDrive } from "./rules.ts";

type GogExit = Parameters<typeof decodeDrive>[0];

type DriveBinTools = DriveRead & {
  write(args: readonly string[]): Promise<GogExit>;
};

const rerun = "Run the same meme remove command again.";

function memeRemoveRepair(repair: string): string {
  return repair
    .replaceAll("keep check", "meme remove")
    .replaceAll("this command", "the same meme remove command");
}

function refused(
  cause: string,
  repair: string,
): {
  readonly kind: "refused";
  readonly cause: string;
  readonly repair: string;
} {
  return { kind: "refused", cause, repair };
}

type TargetLookup =
  | { readonly kind: "live"; readonly id: string }
  | { readonly kind: "in-bin"; readonly place: string }
  | { readonly kind: "missing" }
  | {
      readonly kind: "refused";
      readonly cause: string;
      readonly repair: string;
    };

async function lookupSavedPlace(
  tools: DriveBinTools,
  contentHash: string,
  savedPlace: string,
): Promise<TargetLookup> {
  const got = await readDriveItem(
    tools,
    savedPlace,
    "id,name,mimeType,trashed",
  );
  if (got.kind === "missing") return { kind: "missing" };
  if (got.kind === "error")
    return refused(got.cause, memeRemoveRepair(got.repair));
  const { item } = got;
  if (item.mimeType === undefined)
    return refused(
      `Drive gave no mimeType for saved folder ${savedPlace}`,
      `Inspect Drive item ${savedPlace} by hand, then run the same meme remove command again.`,
    );
  if (!item.folder)
    return refused(
      `Drive item ${savedPlace} is not a folder, so it was not moved to Drive's bin`,
      `Inspect Drive item ${savedPlace} by hand, then run the same meme remove command again.`,
    );
  if (item.name !== contentHash)
    return refused(
      `Drive folder ${savedPlace} is named ${JSON.stringify(item.name)}, not ${contentHash}, so it was not moved to Drive's bin`,
      `Inspect Drive folder ${savedPlace} by hand, then run the same meme remove command again.`,
    );
  if (item.trashed === true) return { kind: "in-bin", place: item.id };
  return { kind: "live", id: item.id };
}

async function lookupByHash(
  tools: DriveBinTools,
  contentHash: string,
): Promise<TargetLookup> {
  const live = await findDriveItems(
    tools,
    `name = '${contentHash}' and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
  );
  if (!live.ok) return refused(live.cause, memeRemoveRepair(live.repair));
  const liveBags = live.items.filter(
    (item) => item.folder && item.name === contentHash,
  );
  if (liveBags.length > 1)
    return refused(
      `Found ${String(liveBags.length)} live Keep copies named ${contentHash} in Drive, so none was moved to Drive's bin`,
      `Inspect the duplicate folders named ${contentHash} in Drive by hand, then run the same meme remove command again.`,
    );
  if (liveBags[0] !== undefined) return { kind: "live", id: liveBags[0].id };
  const binned = await findDriveItems(
    tools,
    `name = '${contentHash}' and mimeType = 'application/vnd.google-apps.folder' and trashed = true`,
  );
  if (!binned.ok) return refused(binned.cause, memeRemoveRepair(binned.repair));
  const binnedBags = binned.items.filter(
    (item) => item.folder && item.name === contentHash,
  );
  if (binnedBags.length > 1)
    return refused(
      `Found ${String(binnedBags.length)} Keep copies named ${contentHash} in Drive's bin`,
      `Inspect the duplicate folders named ${contentHash} in Drive's bin by hand, then run the same meme remove command again.`,
    );
  return binnedBags[0] !== undefined
    ? { kind: "in-bin", place: binnedBags[0].id }
    : { kind: "missing" };
}

function writeErrorOf(exit: GogExit, account: string): KeepBinAnswer | null {
  const answer = decodeDrive(exit, (text) => removeKeepAccount(text, account));
  switch (answer.kind) {
    case "answered":
      return null;
    case "signed-out":
      return refused(
        `gog is not signed in to Drive (${answer.cause})`,
        memeRemoveRepair(signInRepair(answer.reason)),
      );
    case "rate-limited":
      return refused(
        `Drive rate limited the Keep Port (${answer.cause})`,
        `Wait a minute, then run the same meme remove command again.`,
      );
    case "missing":
      return null;
    case "not-installed":
      return refused(notInstalled.cause, memeRemoveRepair(notInstalled.repair));
    case "not-started":
      return refused(
        `gog did not start (${answer.cause})`,
        memeRemoveRepair(`${notStartedRepair}.`),
      );
    case "refused":
      return refused(
        `The Keep Port could not move the copy to Drive's bin (${answer.cause})`,
        `Check that gog works from a terminal, then run the same meme remove command again.`,
      );
    default: {
      const unhandled: never = answer;
      return unhandled;
    }
  }
}

export async function binDriveCopy(
  tools: DriveBinTools,
  target: KeepBinTarget,
): Promise<KeepBinAnswer> {
  if (sha256TextOf(target.contentHash) === undefined)
    return refused(
      `The Keep copy content hash ${JSON.stringify(target.contentHash)} is not a SHA-256 hex digest`,
      `Check the local record, then run the same meme remove command again.`,
    );
  const found =
    target.place !== undefined
      ? await lookupSavedPlace(tools, target.contentHash, target.place)
      : await lookupByHash(tools, target.contentHash);
  if (found.kind !== "live") return found;
  if (!tools.account.ok)
    return refused(
      tools.account.cause,
      memeRemoveRepair(withAccountRepair(tools.account.repair)),
    );
  const account = tools.account.value;
  const exit = await tools.write([
    "--account",
    account,
    "drive",
    "delete",
    found.id,
    "--force",
    "--json",
    "--no-input",
  ]);
  const writeProblem =
    exit.kind === "exited" && exit.exitCode === 0
      ? null
      : writeErrorOf(exit, account);
  const readBack = await readDriveItem(
    tools,
    found.id,
    "id,name,mimeType,trashed",
  );
  if (
    readBack.kind === "found" &&
    readBack.item.folder &&
    readBack.item.name === target.contentHash &&
    readBack.item.trashed === true
  )
    return { kind: "moved", place: readBack.item.id };
  if (writeProblem !== null) return writeProblem;
  if (readBack.kind === "error")
    return refused(readBack.cause, memeRemoveRepair(readBack.repair));
  if (readBack.kind === "missing")
    return refused(
      `Drive folder ${found.id} could not be read back in Drive's bin`,
      `Inspect Drive's bin by hand. ${rerun}`,
    );
  return refused(
    `Drive folder ${found.id} is still not in Drive's bin after asking gog to move it`,
    `Inspect Drive folder ${found.id} in Drive. ${rerun}`,
  );
}
