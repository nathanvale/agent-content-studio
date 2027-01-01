import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { KeepCopy } from "../../../src/keep/rules.ts";

type Recorded = {
  readonly kind: "exited";
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
};

type OutputName =
  | "get-folder"
  | "get-folder-read-only"
  | "get-file"
  | "get-missing"
  | "search-found"
  | "search-empty"
  | "mkdir"
  | "upload"
  | "rename"
  | "missing-account"
  | "signed-out"
  | "rate-limited";

type DriveEntry = {
  readonly id: string;
  name: string;
  parent: string;
  readonly folder: boolean;
  md5: string | undefined;
  sha256?: string | undefined;
  trashed?: boolean;
  shared?: boolean;
  driveId?: string | undefined;
  canAddChildren?: boolean;
};

type Script = {
  readonly signedOut?: boolean;
  readonly offline?: boolean;
  readonly rateLimited?: boolean;
  readonly readOnlyFolder?: boolean;
  readonly omitSha256?: boolean;
  readonly omitMd5?: boolean;
  readonly rateLimitUploads?: readonly number[];
  readonly wrongMd5For?: readonly string[];
  readonly rateLimitGetsOf?: readonly string[];
};

const folderType = "application/vnd.google-apps.folder";

const fixtureRoot = join(import.meta.dir, "../../fixtures/gog");
export const keepFolder = "made-up-keep-folder-01";

function recordedOf(raw: unknown, name: string): Recorded {
  const fields = fieldsOf(raw);
  const { exitCode, stdout, stderr } = fields;
  if (
    typeof exitCode !== "number" ||
    typeof stdout !== "string" ||
    typeof stderr !== "string"
  )
    throw new Error(
      `The recorded ${name} output has no exitCode, stdout and stderr.`,
    );
  return { kind: "exited", exitCode, stdout, stderr };
}

function onlyFixture(): {
  readonly version: string;
  readonly provisional: boolean;
  readonly outputs: Readonly<Record<OutputName, Recorded>>;
} {
  const versions = readdirSync(fixtureRoot);
  const [version] = versions;
  if (version === undefined || versions.length !== 1)
    throw new Error(
      `tests/fixtures/gog holds ${String(versions.length)} gog versions; keep exactly one recording.`,
    );
  const raw: unknown = JSON.parse(
    readFileSync(join(fixtureRoot, version, "drive.json"), "utf8"),
  );
  const outputs = fieldsOf(fieldsOf(raw).outputs);
  const read = (name: OutputName) => recordedOf(outputs[name], name);
  return {
    version,
    provisional: fieldsOf(raw).provisional !== false,
    outputs: {
      "get-folder": read("get-folder"),
      "get-folder-read-only": read("get-folder-read-only"),
      "get-file": read("get-file"),
      "get-missing": read("get-missing"),
      "search-found": read("search-found"),
      "search-empty": read("search-empty"),
      mkdir: read("mkdir"),
      upload: read("upload"),
      rename: read("rename"),
      "missing-account": read("missing-account"),
      "signed-out": read("signed-out"),
      "rate-limited": read("rate-limited"),
    },
  };
}

const fixture = onlyFixture();

function fieldsOf(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};
}

function md5Of(bytes: Uint8Array): string {
  return createHash("md5").update(bytes).digest("hex");
}

function sha256Of(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function flagAfter(args: readonly string[], flag: string): string | undefined {
  const joined = args.find((arg) => arg.startsWith(`${flag}=`));
  if (joined !== undefined) return joined.slice(flag.length + 1);
  const at = args.indexOf(flag);
  const value = at < 0 ? undefined : args[at + 1];
  if (value?.startsWith("-") === true)
    throw new Error(`expected a value for ${flag} but got ${value}`);
  return value;
}

export class RecordedDrive {
  static readonly version = fixture.version;
  static readonly provisional = fixture.provisional;
  readonly calls: string[][] = [];
  readonly written: string[][] = [];
  readonly accounts: string[] = [];
  readonly entries = new Map<string, DriveEntry>();
  readonly released: string[] = [];
  private readonly outputs: Readonly<Record<OutputName, Recorded>>;
  private readonly script: Script;
  private readonly wrongMd5: Set<string>;
  private readonly rateLimitGets: Set<string>;
  private readonly staged = new Map<string, Uint8Array>();
  private minted = 0;
  private uploads = 0;

  constructor(script: Script = {}) {
    this.outputs = fixture.outputs;
    this.script = script;
    this.wrongMd5 = new Set(script.wrongMd5For);
    this.rateLimitGets = new Set(script.rateLimitGetsOf);
    this.entries.set(keepFolder, {
      id: keepFolder,
      name: "made-up keep folder",
      parent: "root",
      folder: true,
      md5: undefined,
      canAddChildren: script.readOnlyFolder !== true,
    });
  }

  heal(): void {
    this.wrongMd5.clear();
  }

  seedFolder(entry: {
    readonly id: string;
    readonly name: string;
    readonly parent: string;
    readonly shared?: boolean;
    readonly driveId?: string;
    readonly trashed?: boolean;
    readonly canAddChildren?: boolean;
  }): void {
    this.entries.set(entry.id, {
      id: entry.id,
      name: entry.name,
      parent: entry.parent,
      folder: true,
      md5: undefined,
      shared: entry.shared === true,
      driveId: entry.driveId,
      trashed: entry.trashed === true,
      canAddChildren: entry.canAddChildren ?? true,
    });
  }

  seedItem(entry: {
    readonly id: string;
    readonly name: string;
    readonly parent: string;
    readonly folder: boolean;
    readonly trashed?: boolean;
  }): void {
    this.entries.set(entry.id, {
      ...entry,
      md5: entry.folder ? undefined : "d41d8cd98f00b204e9800998ecf8427e",
    });
  }

  get writes(): string[][] {
    return this.calls.filter(
      ([, verb]) =>
        verb === "upload" ||
        verb === "mkdir" ||
        verb === "rename" ||
        verb === "delete" ||
        verb === "download",
    );
  }

  readonly write = (args: readonly string[]): Promise<Recorded> => {
    this.written.push(args[0] === "--account" ? args.slice(2) : [...args]);
    return this.gog(args);
  };

  readonly stage = (files: KeepCopy["files"]) => {
    this.minted += 1;
    const root = `/made-up/staged-${String(this.minted)}`;
    const paths = new Map<string, string>();
    for (const file of files) {
      paths.set(file.path, `${root}/${file.path}`);
      this.staged.set(`${root}/${file.path}`, file.bytes);
    }
    return Promise.resolve({
      paths,
      release: () => {
        this.released.push(root);
        return Promise.resolve();
      },
    });
  };

  readonly gog = (given: readonly string[]): Promise<Recorded> => {
    const [flag, account] = given;
    if (flag !== "--account" || account === undefined) {
      this.calls.push([...given]);
      return Promise.resolve(this.outputs["missing-account"]);
    }
    this.accounts.push(account);
    const args = given.slice(2);
    this.calls.push([...args]);
    if (this.script.signedOut === true)
      return Promise.resolve(this.outputs["signed-out"]);
    if (this.script.offline === true)
      return Promise.resolve({
        kind: "exited",
        exitCode: 1,
        stdout: "",
        stderr: "dial tcp: lookup www.googleapis.com: no such host\n",
      });
    if (this.script.rateLimited === true)
      return Promise.resolve(this.outputs["rate-limited"]);
    const [, verb] = args;
    switch (verb) {
      case "get":
        return Promise.resolve(
          this.get(args[2] ?? "", flagAfter(args, "--fields")),
        );
      case "search":
        return Promise.resolve(
          this.search(args[2] ?? "", Number(flagAfter(args, "--max") ?? "100")),
        );
      case "mkdir":
        return Promise.resolve(
          this.made(args[2] ?? "", flagAfter(args, "--parent") ?? ""),
        );
      case "upload":
        return Promise.resolve(this.upload(args));
      case "rename":
        return Promise.resolve(this.renamed(args[2] ?? "", args[3] ?? ""));
      case "delete":
        return Promise.resolve(this.binned(args));
      case undefined:
      default:
        throw new Error(
          `The recorded Drive has no output for ${args.join(" ")}.`,
        );
    }
  };

  private shaped(
    template: Recorded,
    entries: readonly DriveEntry[],
    fields?: string,
  ): Recorded {
    const recorded: unknown = JSON.parse(template.stdout);
    const wanted = new Set(fields === undefined ? [] : fields.split(","));
    const fill = (shape: unknown, entry: DriveEntry) => {
      const filled: Record<string, unknown> = {
        ...fieldsOf(shape),
        id: entry.id,
        name: entry.name,
        mimeType: entry.folder ? folderType : "application/octet-stream",
      };
      if (entry.folder || entry.md5 === undefined) delete filled.md5Checksum;
      else if (
        Object.hasOwn(filled, "md5Checksum") ||
        wanted.has("md5Checksum")
      )
        filled.md5Checksum = entry.md5;
      if (
        !entry.folder &&
        entry.sha256 !== undefined &&
        wanted.has("sha256Checksum")
      )
        filled.sha256Checksum = entry.sha256;
      if (wanted.has("trashed")) filled.trashed = entry.trashed === true;
      if (wanted.has("shared") && entry.shared === true) filled.shared = true;
      if (wanted.has("driveId") && entry.driveId !== undefined)
        filled.driveId = entry.driveId;
      return filled;
    };
    const listOf = (items: unknown) =>
      entries.map((entry) => fill(Array.isArray(items) ? items[0] : {}, entry));
    const [first] = entries;
    if (first === undefined) throw new Error("A shaped output needs an entry.");
    if (Array.isArray(recorded))
      return { ...template, stdout: JSON.stringify(listOf(recorded)) };
    const envelope = fieldsOf(recorded);
    const key = ["files", "file", "folder"].find((name) =>
      Object.hasOwn(envelope, name),
    );
    const value =
      key === undefined
        ? fill(envelope, first)
        : Array.isArray(envelope[key])
          ? listOf(envelope[key])
          : fill(envelope[key], first);
    return {
      ...template,
      stdout: JSON.stringify(
        key === undefined ? value : { ...envelope, [key]: value },
      ),
    };
  }

  private get(id: string, fields?: string): Recorded {
    const entry = this.entries.get(id);
    if (entry === undefined) return this.outputs["get-missing"];
    if (this.rateLimitGets.delete(entry.name))
      return this.outputs["rate-limited"];
    const template = entry.folder
      ? entry.canAddChildren === false
        ? this.outputs["get-folder-read-only"]
        : this.outputs["get-folder"]
      : this.outputs["get-file"];
    return this.shaped(template, [entry], fields);
  }

  private search(query: string, max: number): Recorded {
    const parent = /'([^']+)' in parents/.exec(query)?.[1];
    const rawName = /name = '((?:\\.|[^'\\])*)'/.exec(query)?.[1];
    const name =
      rawName === undefined
        ? undefined
        : rawName.replaceAll("\\'", "'").replaceAll("\\\\", "\\");
    const foldersOnly = query.includes(`mimeType = '${folderType}'`);
    const liveOnly = query.includes("trashed = false");
    const trashedOnly = query.includes("trashed = true");
    const found = [...this.entries.values()]
      .filter(
        (entry) =>
          (parent === undefined || entry.parent === parent) &&
          (name === undefined || entry.name === name) &&
          (!foldersOnly || entry.folder) &&
          !(liveOnly && entry.trashed === true) &&
          !(trashedOnly && entry.trashed !== true),
      )
      .slice(0, max);
    return found.length === 0
      ? this.outputs["search-empty"]
      : this.shaped(this.outputs["search-found"], found);
  }

  private renamed(id: string, name: string): Recorded {
    const entry = this.entries.get(id);
    if (entry === undefined) return this.outputs["get-missing"];
    entry.name = name;
    return this.shaped(this.outputs.rename, [entry]);
  }

  private binned(args: readonly string[]): Recorded {
    if (args.includes("--permanent"))
      throw new Error("RecordedDrive forbids --permanent on drive delete.");
    if (!args.includes("--force"))
      return {
        kind: "exited",
        exitCode: 2,
        stdout: "",
        stderr: "refusing destructive delete without --force\n",
      };
    const id = args[2] ?? "";
    const entry = this.entries.get(id);
    if (entry === undefined) return this.outputs["get-missing"];
    entry.trashed = true;
    return { kind: "exited", exitCode: 0, stdout: "", stderr: "" };
  }

  private made(name: string, parent: string): Recorded {
    this.minted += 1;
    const entry: DriveEntry = {
      id: `made-up-folder-${String(this.minted)}`,
      name,
      parent,
      folder: true,
      md5: undefined,
    };
    this.entries.set(entry.id, entry);
    return this.shaped(this.outputs.mkdir, [entry]);
  }

  private upload(args: readonly string[]): Recorded {
    this.uploads += 1;
    if (this.script.rateLimitUploads?.includes(this.uploads) === true)
      return this.outputs["rate-limited"];
    const local = args[2] ?? "";
    const bytes = this.staged.get(local) ?? readFileSync(local);
    const replacing = flagAfter(args, "--replace");
    const before =
      replacing === undefined ? undefined : this.entries.get(replacing);
    this.minted += 1;
    const entry: DriveEntry = before ?? {
      id: `made-up-file-${String(this.minted)}`,
      name: flagAfter(args, "--name") ?? "",
      parent: flagAfter(args, "--parent") ?? "",
      folder: false,
      md5: undefined,
    };
    entry.md5 =
      this.script.omitMd5 === true
        ? undefined
        : this.wrongMd5.has(entry.name)
          ? "f".repeat(32)
          : md5Of(bytes);
    entry.sha256 =
      this.script.omitSha256 === true ? undefined : sha256Of(bytes);
    this.entries.set(entry.id, entry);
    return this.shaped(this.outputs.upload, [entry]);
  }
}

export const gogAgain =
  "Look at the keep-account Setting's account in gog auth list --json first. If it has no sign-in there, or its scopes show only drive.file, run gog auth add <keep-account> --services drive --drive-scope file. A new sign-in replaces a wider one and narrows it, so to keep that access sign in again with the services and scopes it has now, drive among them.";
