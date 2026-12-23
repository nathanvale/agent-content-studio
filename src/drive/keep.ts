import { createHash } from "node:crypto";
import type { KeepCopy } from "../keep/rules.ts";
import { sha256TextOf } from "../pack/rules.ts";
import type { Parsed } from "../pack/rules.ts";
import { removeKeepAccount } from "../shared/account-text.ts";
import type { KeepPort } from "../shared/ports.ts";
import {
  decideContent,
  decideKeepFolder,
  decodeDrive,
  parseDrive,
} from "./rules.ts";
import { signInText, signInFlags } from "./sign-ins.ts";

type GogExit = Parameters<typeof decodeDrive>[0];

const notStartedRepair =
  "Check that gog is installed and runs from a terminal, then run this command again";
const notInstalled = {
  cause: "The Keep Port runs gog, and gog is not on PATH",
  repair: `Install gog. If gog auth list does not name your Google account, sign it in with gog auth add <your Google account> ${signInFlags.join(" ")}. Then run this command again.`,
};
type DriveItem = Extract<
  ReturnType<typeof parseDrive>,
  { readonly ok: true }
>["value"][number];
type KeptCopy = Awaited<ReturnType<KeepPort["put"]>>;
type KeepReadiness = Awaited<ReturnType<KeepPort["ready"]>>;

type Staged = {
  readonly paths: ReadonlyMap<string, string>;
  release(): Promise<void>;
};

type DriveTools = {
  readonly folder: string;
  readonly account: Parsed<string>;
  gog(args: readonly string[]): Promise<GogExit>;
  write(args: readonly string[]): Promise<GogExit>;
  stage(files: KeepCopy["files"]): Promise<Staged>;
};

const manifestPath = "manifest-sha256.txt";
const pendingManifest = `${manifestPath}.pending`;
const rerun = "the same artifact promote command";

function withAccountHint(repair: string): string {
  return `${repair} gog auth list names the accounts gog has signed in; sign in one that is not there yet with gog auth add <account> ${signInFlags.join(" ")}.`;
}

function signInRepair(
  reason: "no-account" | "no-credentials" | "no-token",
): string {
  switch (reason) {
    case "no-account":
      return "Set the keep-account Setting in the user Layer to the gog account that owns the keep-folder (gog auth list names them), then run this command again.";
    case "no-credentials":
      return `Give gog its OAuth client with gog auth credentials <the OAuth client ID JSON file>, then sign in. ${signInText} Then run this command again.`;
    case "no-token":
      return `Sign gog in again. ${signInText} Check it with gog auth list --check, then run this command again.`;
    default: {
      const unhandled: never = reason;
      return unhandled;
    }
  }
}

function answerOf(
  exit: GogExit,
  account: string,
): ReturnType<typeof decodeDrive> {
  return decodeDrive(exit, (text) => removeKeepAccount(text, account));
}

function md5Of(bytes: Uint8Array): string {
  return createHash("md5").update(bytes).digest("hex");
}

function refusedWith(cause: string, repair: string): Error {
  return new Error(`${cause}. ${repair}`);
}

function parentOf(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? "" : path.slice(0, slash);
}

function baseOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

export class DriveKeep implements KeepPort {
  readonly capabilities = {
    keep: "drive",
    contentHash: "sha256",
    checksum: "md5",
    bagIt: true,
  } as const;
  private readonly tools: DriveTools;

  constructor(tools: DriveTools) {
    this.tools = tools;
  }

  private async items(
    args: readonly string[],
    channel: "read" | "write" = "read",
  ): Promise<readonly DriveItem[]> {
    const { account } = this.tools;
    if (!account.ok)
      throw refusedWith(account.cause, withAccountHint(account.repair));
    const full = ["--account", account.value, ...args, "--json", "--no-input"];
    const answer = answerOf(
      await (channel === "write"
        ? this.tools.write(full)
        : this.tools.gog(full)),
      account.value,
    );
    switch (answer.kind) {
      case "answered": {
        const parsed = parseDrive(answer.json);
        if (!parsed.ok) throw refusedWith(parsed.cause, parsed.repair);
        return parsed.value;
      }
      case "signed-out":
        throw refusedWith(
          `gog is not signed in to Drive (${answer.cause})`,
          signInRepair(answer.reason),
        );
      case "rate-limited":
        throw refusedWith(
          `Drive rate limited the Keep Port (${answer.cause})`,
          `Wait a minute, then run ${rerun} again; it finishes the copy and uploads no file that Drive already holds`,
        );
      case "missing":
        throw refusedWith(
          `Drive has no item that the Keep Port asked for (${answer.cause})`,
          `Run ${rerun} again; if it repeats, check the keep-folder Setting`,
        );
      case "not-installed":
        throw refusedWith(notInstalled.cause, notInstalled.repair);
      case "not-started":
        throw refusedWith(
          `gog did not start (${answer.cause})`,
          notStartedRepair,
        );
      case "refused":
        throw refusedWith(
          answer.cause,
          `Run ${rerun} again once gog works from a terminal`,
        );
      default: {
        const unhandled: never = answer;
        return unhandled;
      }
    }
  }

  private children(parent: string): Promise<readonly DriveItem[]> {
    return this.items([
      "drive",
      "search",
      `'${parent}' in parents and trashed = false`,
      "--raw-query",
      "--max",
      "100",
    ]);
  }

  private async checked(id: string): Promise<DriveItem | undefined> {
    const [item] = await this.items([
      "drive",
      "get",
      id,
      "--fields",
      "id,name,mimeType,md5Checksum",
    ]);
    return item;
  }

  private async bagFolder(contentHash: string): Promise<DriveItem | undefined> {
    const found = await this.items([
      "drive",
      "search",
      `name = '${contentHash}' and '${this.tools.folder}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
      "--raw-query",
      "--max",
      "10",
    ]);
    return found.find((item) => item.folder && item.name === contentHash);
  }

  private async makeFolder(name: string, parent: string): Promise<DriveItem> {
    const [made] = await this.items(
      ["drive", "mkdir", name, "--parent", parent],
      "write",
    );
    if (made === undefined)
      throw refusedWith(
        `gog made the Drive folder ${name} and named no ID for it`,
        `Run ${rerun} again`,
      );
    return made;
  }

  async ready(): Promise<KeepReadiness> {
    const { folder, account: chosen } = this.tools;
    if (!chosen.ok)
      return {
        kind: "refused",
        cause: chosen.cause,
        repair: withAccountHint(chosen.repair),
      };
    const account = chosen.value;
    const answer = answerOf(
      await this.tools.gog([
        "--account",
        account,
        "drive",
        "get",
        folder,
        "--fields",
        "id,name,mimeType,capabilities/canAddChildren",
        "--json",
        "--no-input",
      ]),
      account,
    );
    const setRepair =
      "Set the keep-folder Setting to the ID of a Drive folder this gog account can write, then run this command again.";
    switch (answer.kind) {
      case "answered": {
        const parsed = parseDrive(answer.json);
        if (!parsed.ok)
          return {
            kind: "refused",
            cause: parsed.cause,
            repair: parsed.repair,
          };
        const decision = decideKeepFolder(parsed.value[0], setRepair);
        return decision.ok
          ? { kind: "ready" }
          : {
              kind: "refused",
              cause: decision.cause,
              repair: decision.repair,
            };
      }
      case "signed-out":
        return {
          kind: "refused",
          cause: `gog is not signed in to Drive (${answer.cause})`,
          repair: signInRepair(answer.reason),
        };
      case "missing":
        return {
          kind: "refused",
          cause: `Drive has no folder with the keep-folder Setting's ID (${answer.cause})`,
          repair: setRepair,
        };
      case "not-installed":
        return { kind: "refused", ...notInstalled };
      case "not-started":
        return {
          kind: "refused",
          cause: `gog did not start (${answer.cause})`,
          repair: `${notStartedRepair}.`,
        };
      case "rate-limited":
      case "refused":
        return {
          kind: "refused",
          cause: `The Keep Port cannot reach Drive (${answer.cause})`,
          repair:
            "Wait a minute, check that gog works from a terminal, then run this command again.",
        };
      default: {
        const unhandled: never = answer;
        return unhandled;
      }
    }
  }

  async find(contentHash: string): Promise<KeptCopy | undefined> {
    if (sha256TextOf(contentHash) === undefined) return undefined;
    const bag = await this.bagFolder(contentHash);
    if (bag === undefined) return undefined;
    const inside = await this.children(bag.id);
    return inside.some((item) => !item.folder && item.name === manifestPath)
      ? { name: bag.name, contentHash }
      : undefined;
  }

  async put(copy: KeepCopy): Promise<KeptCopy> {
    if (sha256TextOf(copy.contentHash) === undefined)
      throw refusedWith(
        `The Keep copy ${copy.name} has no SHA-256 content hash`,
        "Make the copy with keepCopyFor",
      );
    const kept = await this.find(copy.contentHash);
    if (kept !== undefined) return kept;
    const bag =
      (await this.bagFolder(copy.contentHash)) ??
      (await this.makeFolder(copy.contentHash, this.tools.folder));
    const staged = await this.tools.stage(copy.files);
    try {
      const folders = new Map<string, string>([["", bag.id]]);
      const listings = new Map<string, readonly DriveItem[]>();
      const payload = copy.files.filter((file) => file.path !== manifestPath);
      const manifest = copy.files.find((file) => file.path === manifestPath);
      if (manifest === undefined)
        throw refusedWith(
          `The Keep copy ${copy.name} has no ${manifestPath}`,
          "Make the copy with keepCopyFor",
        );
      for (const file of [...payload, manifest]) {
        const local = staged.paths.get(file.path);
        if (local === undefined)
          throw refusedWith(
            `The Keep copy ${copy.name} staged no local file for ${file.path}`,
            `Run ${rerun} again`,
          );
        const parent = await this.folderFor(
          parentOf(file.path),
          folders,
          listings,
        );
        const name = file === manifest ? pendingManifest : baseOf(file.path);
        const kept = await this.keepFile(
          { path: file.path, name, localMd5: md5Of(file.bytes), local },
          parent,
          listings,
        );
        if (file === manifest)
          await this.items(["drive", "rename", kept.id, manifestPath], "write");
      }
    } finally {
      await staged.release();
    }
    return { name: bag.name, contentHash: copy.contentHash };
  }

  private async listing(
    parent: string,
    listings: Map<string, readonly DriveItem[]>,
  ): Promise<readonly DriveItem[]> {
    const known = listings.get(parent);
    if (known !== undefined) return known;
    const found = await this.children(parent);
    listings.set(parent, found);
    return found;
  }

  private async folderFor(
    path: string,
    folders: Map<string, string>,
    listings: Map<string, readonly DriveItem[]>,
  ): Promise<string> {
    const known = folders.get(path);
    if (known !== undefined) return known;
    const above = await this.folderFor(parentOf(path), folders, listings);
    const name = baseOf(path);
    const existing = (await this.listing(above, listings)).find(
      (item) => item.folder && item.name === name,
    );
    const id = existing?.id ?? (await this.makeFolder(name, above)).id;
    folders.set(path, id);
    return id;
  }

  private async keepFile(
    file: {
      readonly path: string;
      readonly name: string;
      readonly localMd5: string;
      readonly local: string;
    },
    parent: string,
    listings: Map<string, readonly DriveItem[]>,
  ): Promise<DriveItem> {
    const { path, name, localMd5, local } = file;
    const existing = (await this.listing(parent, listings)).find(
      (item) => !item.folder && item.name === name,
    );
    if (existing !== undefined) {
      const before = await this.checked(existing.id);
      if (before !== undefined && decideContent(path, localMd5, before).ok)
        return before;
    }
    const [uploaded] = await this.items(
      existing === undefined
        ? ["drive", "upload", local, "--parent", parent, "--name", name]
        : ["drive", "upload", local, "--replace", existing.id],
      "write",
    );
    if (uploaded === undefined)
      throw refusedWith(
        `gog uploaded ${path} and named no Drive ID for it`,
        `Run ${rerun} again`,
      );
    const after = await this.checked(uploaded.id);
    const verdict = decideContent(
      path,
      localMd5,
      after ?? { ...uploaded, md5: undefined },
    );
    if (!verdict.ok) throw refusedWith(verdict.cause, verdict.repair);
    return after ?? uploaded;
  }
}
