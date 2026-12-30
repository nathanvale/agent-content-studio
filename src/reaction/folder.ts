import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { writeRootedFile } from "agent-cli-kernel/rooted-file";
import { ArtifactKey } from "../artifact/rules.ts";
import { readBytes } from "../shared/read-bytes.ts";
import { parseStrictJson } from "../shared/strict-text.ts";
import { parseReaction, reactionToJson } from "./rules.ts";
import type { Reaction, ReactionIssue, ReactionSlot } from "./rules.ts";

const reactionByteLimit = 64 * 1024;
const reactionsSubfolder = "reactions";

function codeOf(error: unknown): string | undefined {
  const code: unknown = Reflect.get(Object(error), "code");
  return typeof code === "string" ? code : undefined;
}

function reactionFileName(artifact: ArtifactKey, slot: ReactionSlot): string {
  return `${artifact.text}.${slot}.json`;
}

function parseReactionFileName(
  name: string,
): { readonly artifact: ArtifactKey; readonly slot: ReactionSlot } | undefined {
  const suffixes: readonly (readonly [string, ReactionSlot])[] = [
    [".sender.json", "sender"],
    [".recipient.json", "recipient"],
    [".running-gag.json", "running-gag"],
  ];
  for (const [suffix, slot] of suffixes) {
    if (!name.endsWith(suffix)) continue;
    const rawKey = name.slice(0, -suffix.length);
    const key = ArtifactKey.parse(rawKey);
    return key.ok ? { artifact: key.value, slot } : undefined;
  }
  return undefined;
}

export type ReactionFolderRefused =
  | { readonly status: "no-private-folder" }
  | { readonly status: "folder-missing"; readonly path: string }
  | {
      readonly status: "not-readable";
      readonly path: string;
      readonly reason: string;
    };

type FolderReady = {
  readonly status: "ready";
  readonly privateFolder: string;
  readonly realPrivateFolder: string;
  readonly reactionsExist: boolean;
  readonly entries: readonly string[];
};

function checkReactionsSubfolder(
  privateFolder: string,
  realPrivateFolder: string,
): ReactionFolderRefused | FolderReady {
  const reactionsPath = join(realPrivateFolder, reactionsSubfolder);
  const displayReactionsPath = join(privateFolder, reactionsSubfolder);
  let reactionsStat;
  try {
    reactionsStat = lstatSync(reactionsPath);
  } catch (error) {
    const code = codeOf(error);
    if (code === "ENOENT")
      return {
        status: "ready",
        privateFolder,
        realPrivateFolder,
        reactionsExist: false,
        entries: [],
      };
    return {
      status: "not-readable",
      path: displayReactionsPath,
      reason: `reactions folder cannot be checked (${code ?? "error"})`,
    };
  }
  if (reactionsStat.isSymbolicLink())
    return {
      status: "not-readable",
      path: displayReactionsPath,
      reason: "reactions folder is a symbolic link",
    };
  if (!reactionsStat.isDirectory())
    return {
      status: "not-readable",
      path: displayReactionsPath,
      reason: "reactions path is not a folder",
    };
  try {
    return {
      status: "ready",
      privateFolder,
      realPrivateFolder,
      reactionsExist: true,
      entries: readdirSync(reactionsPath).toSorted(),
    };
  } catch (error) {
    return {
      status: "not-readable",
      path: displayReactionsPath,
      reason: `reactions folder cannot be read (${codeOf(error) ?? "error"})`,
    };
  }
}

function checkPrivateFolder(
  privateFolder: string | null,
): ReactionFolderRefused | FolderReady {
  if (privateFolder === null) return { status: "no-private-folder" };
  let rootStat;
  try {
    rootStat = statSync(privateFolder);
  } catch (error) {
    const code = codeOf(error);
    if (code === "ENOENT" || code === "ENOTDIR")
      return { status: "folder-missing", path: privateFolder };
    return {
      status: "not-readable",
      path: privateFolder,
      reason: `cannot access private folder (${code ?? "error"})`,
    };
  }
  if (!rootStat.isDirectory())
    return {
      status: "not-readable",
      path: privateFolder,
      reason: "private folder path is not a folder",
    };
  try {
    readdirSync(privateFolder);
    return checkReactionsSubfolder(privateFolder, realpathSync(privateFolder));
  } catch (error) {
    return {
      status: "not-readable",
      path: privateFolder,
      reason: `private folder cannot be read (${codeOf(error) ?? "error"})`,
    };
  }
}

export function checkReactionFolder(
  privateFolder: string | null,
):
  | ReactionFolderRefused
  | { readonly status: "ready"; readonly realPrivateFolder: string } {
  const folder = checkPrivateFolder(privateFolder);
  return folder.status === "ready"
    ? { status: "ready", realPrivateFolder: folder.realPrivateFolder }
    : folder;
}

type SingleReactionRead =
  | ReactionFolderRefused
  | { readonly status: "missing"; readonly realPrivateFolder: string }
  | {
      readonly status: "found";
      readonly reaction: Reaction;
      readonly realPrivateFolder: string;
    };

export function readReactionSlot(input: {
  readonly privateFolder: string | null;
  readonly artifact: ArtifactKey;
  readonly imageSha256: string;
  readonly slot: ReactionSlot;
}): SingleReactionRead {
  const folder = checkPrivateFolder(input.privateFolder);
  if (folder.status !== "ready") return folder;
  if (!folder.reactionsExist)
    return { status: "missing", realPrivateFolder: folder.realPrivateFolder };
  const fileName = reactionFileName(input.artifact, input.slot);
  const displayPath = join(folder.privateFolder, reactionsSubfolder, fileName);
  const read = readBytes(
    folder.privateFolder,
    join(reactionsSubfolder, fileName),
    reactionByteLimit,
  );
  switch (read.kind) {
    case "missing":
      return { status: "missing", realPrivateFolder: folder.realPrivateFolder };
    case "locked":
    case "unopened":
      return {
        status: "not-readable",
        path: displayPath,
        reason: `Reaction file cannot be read (${read.code})`,
      };
    case "refused":
      return {
        status: "not-readable",
        path: displayPath,
        reason: read.message,
      };
    case "read": {
      const json = parseStrictJson(read.bytes);
      if (json.kind !== "ok")
        return {
          status: "not-readable",
          path: displayPath,
          reason: "Reaction file is not UTF-8 JSON",
        };
      const parsed = parseReaction(json.value, input.slot);
      if (!parsed.ok)
        return {
          status: "not-readable",
          path: displayPath,
          reason: parsed.reason,
        };
      if (parsed.value.artifact.text !== input.artifact.text)
        return {
          status: "not-readable",
          path: displayPath,
          reason: "Reaction file Artifact key does not match",
        };
      if (parsed.value.imageSha256 !== input.imageSha256)
        return {
          status: "not-readable",
          path: displayPath,
          reason: "Reaction file picture SHA-256 does not match",
        };
      return {
        status: "found",
        reaction: parsed.value,
        realPrivateFolder: folder.realPrivateFolder,
      };
    }
    default: {
      const unhandled: never = read;
      return unhandled;
    }
  }
}

type DamagedArtifactFact = {
  readonly kind: "artifact" | "concept";
  readonly imageSha256: string | null;
};

type ReactionsRead =
  | ReactionFolderRefused
  | {
      readonly status: "read";
      readonly reactions: readonly Reaction[];
      readonly unreadable: readonly ReactionIssue[];
      readonly unexpected: readonly ReactionIssue[];
      readonly unreadableRecipientArtifacts: ReadonlySet<string>;
      readonly affectedDamagedArtifacts: ReadonlySet<string>;
    };

type EntryOutcome =
  | { readonly kind: "skip" }
  | { readonly kind: "ok"; readonly reaction: Reaction }
  | { readonly kind: "unexpected"; readonly issue: ReactionIssue }
  | { readonly kind: "deferred"; readonly artifact: string }
  | {
      readonly kind: "unreadable";
      readonly issue: ReactionIssue;
      readonly recipientArtifact: string | null;
    };

function readOneReactionEntry(
  privateFolder: string,
  entry: string,
  imageSha256ByArtifact: ReadonlyMap<string, string>,
  damagedArtifacts: ReadonlyMap<string, DamagedArtifactFact>,
): EntryOutcome {
  const displayPath = join(privateFolder, reactionsSubfolder, entry);
  const parsedName = parseReactionFileName(entry);
  if (parsedName === undefined)
    return {
      kind: "unexpected",
      issue: {
        path: displayPath,
        reason: "not a Reaction file",
      },
    };
  const fail = (reason: string): EntryOutcome => ({
    kind: "unreadable",
    issue: { path: displayPath, reason },
    recipientArtifact:
      parsedName.slot === "recipient" ? parsedName.artifact.text : null,
  });
  const read = readBytes(
    privateFolder,
    join(reactionsSubfolder, entry),
    reactionByteLimit,
  );
  if (read.kind === "missing") return { kind: "skip" };
  if (read.kind === "locked" || read.kind === "unopened")
    return fail(`Reaction file cannot be read (${read.code})`);
  if (read.kind === "refused") return fail(read.message);
  const json = parseStrictJson(read.bytes);
  if (json.kind !== "ok") return fail("Reaction file is not UTF-8 JSON");
  const parsed = parseReaction(json.value, parsedName.slot);
  if (!parsed.ok) return fail(parsed.reason);
  if (parsed.value.artifact.text !== parsedName.artifact.text)
    return fail("Reaction file Artifact key does not match file name");
  const damaged = damagedArtifacts.get(parsed.value.artifact.text);
  if (damaged !== undefined) {
    if (
      damaged.imageSha256 !== null &&
      parsed.value.imageSha256 !== damaged.imageSha256
    )
      return fail("Reaction file picture SHA-256 does not match");
    return { kind: "deferred", artifact: parsed.value.artifact.text };
  }
  const expectedSha = imageSha256ByArtifact.get(parsed.value.artifact.text);
  if (expectedSha === undefined)
    return fail("Reaction file does not match a final meme Artifact");
  if (parsed.value.imageSha256 !== expectedSha)
    return fail("Reaction file picture SHA-256 does not match");
  return { kind: "ok", reaction: parsed.value };
}

export function readReactions(
  privateFolder: string | null,
  imageSha256ByArtifact: ReadonlyMap<string, string>,
  damagedArtifacts: ReadonlyMap<string, DamagedArtifactFact> = new Map(),
): ReactionsRead {
  const folder = checkPrivateFolder(privateFolder);
  if (folder.status !== "ready") return folder;
  if (!folder.reactionsExist)
    return {
      status: "read",
      reactions: [],
      unreadable: [],
      unexpected: [],
      unreadableRecipientArtifacts: new Set(),
      affectedDamagedArtifacts: new Set(),
    };
  const reactions: Reaction[] = [];
  const unreadable: ReactionIssue[] = [];
  const unexpected: ReactionIssue[] = [];
  const unreadableRecipientArtifacts = new Set<string>();
  const affectedDamagedArtifacts = new Set<string>();
  for (const entry of folder.entries) {
    const outcome = readOneReactionEntry(
      folder.privateFolder,
      entry,
      imageSha256ByArtifact,
      damagedArtifacts,
    );
    switch (outcome.kind) {
      case "ok":
        reactions.push(outcome.reaction);
        break;
      case "unexpected":
        unexpected.push(outcome.issue);
        break;
      case "deferred":
        affectedDamagedArtifacts.add(outcome.artifact);
        break;
      case "unreadable":
        unreadable.push(outcome.issue);
        if (outcome.recipientArtifact !== null)
          unreadableRecipientArtifacts.add(outcome.recipientArtifact);
        break;
      case "skip":
        break;
      default: {
        const unhandled: never = outcome;
        return unhandled;
      }
    }
  }
  return {
    status: "read",
    reactions,
    unreadable,
    unexpected,
    unreadableRecipientArtifacts,
    affectedDamagedArtifacts,
  };
}

type ReactionWriteResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly kind: "refused"; readonly reason: string }
  | {
      readonly ok: false;
      readonly kind: "unconfirmed";
      readonly reason: string;
    };

function ensureReactionsFolder(
  folder: FolderReady,
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  const reactionsPath = join(folder.realPrivateFolder, reactionsSubfolder);
  if (!folder.reactionsExist) {
    try {
      mkdirSync(reactionsPath, { mode: 0o700 });
      chmodSync(reactionsPath, 0o700);
    } catch (error) {
      const code = codeOf(error);
      if (code !== "EEXIST")
        return {
          ok: false,
          reason: `reactions folder could not be created (${code ?? "error"})`,
        };
    }
  }
  try {
    const stat = lstatSync(reactionsPath);
    if (stat.isSymbolicLink())
      return { ok: false, reason: "reactions folder is a symbolic link" };
    if (!stat.isDirectory())
      return { ok: false, reason: "reactions path is not a folder" };
  } catch (error) {
    return {
      ok: false,
      reason: `reactions folder could not be checked (${codeOf(error) ?? "error"})`,
    };
  }
  return { ok: true };
}

export function writeReaction(
  privateFolder: string | null,
  reaction: Reaction,
): ReactionWriteResult {
  const folder = checkPrivateFolder(privateFolder);
  if (folder.status === "no-private-folder")
    return {
      ok: false,
      kind: "refused",
      reason: "no private folder is set",
    };
  if (folder.status === "folder-missing")
    return {
      ok: false,
      kind: "refused",
      reason: `private folder ${folder.path} is missing`,
    };
  if (folder.status === "not-readable")
    return {
      ok: false,
      kind: "refused",
      reason: `${folder.path} is not readable (${folder.reason})`,
    };
  const ready = ensureReactionsFolder(folder);
  if (!ready.ok) return { ok: false, kind: "refused", reason: ready.reason };

  const slot: ReactionSlot =
    reaction.kind === "running-gag" ? "running-gag" : reaction.from;
  const fileName = reactionFileName(reaction.artifact, slot);
  const bytes = new TextEncoder().encode(
    `${JSON.stringify(reactionToJson(reaction), null, 2)}\n`,
  );
  const written = writeRootedFile(
    folder.privateFolder,
    join(reactionsSubfolder, fileName),
    bytes,
    { mode: 0o600 },
  );
  switch (written.kind) {
    case "written":
      return { ok: true };
    case "missing":
      return {
        ok: false,
        kind: "refused",
        reason: "reactions folder is missing",
      };
    case "refused":
      return { ok: false, kind: "refused", reason: written.message };
    case "failed":
      return { ok: false, kind: "refused", reason: written.message };
    case "unconfirmed":
      return { ok: false, kind: "unconfirmed", reason: written.message };
    default: {
      const unhandled: never = written;
      return unhandled;
    }
  }
}
