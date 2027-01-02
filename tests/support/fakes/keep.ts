import type { CheckReport, KeepSetupCheck } from "../../../src/doctor/rules.ts";
import { keepCheckEntriesOf, keepChecks } from "../../../src/keep/rules.ts";
import type {
  KeepBinAnswer,
  KeepBinTarget,
  KeepCheckAnswer,
  KeepCheckTarget,
  KeepCopy,
  KeepAddressAnswer,
  KeepAddressTarget,
  ReadableLookAnswer,
  ReadableLookTarget,
  ReadablePutAnswer,
  ReadablePutTarget,
} from "../../../src/keep/rules.ts";
import { md5Of } from "../../../src/keep/rules.ts";
import type { KeepPort } from "../../../src/shared/ports.ts";
import type { KeptCopy } from "./ports.ts";

type FakeReadableFolder = {
  readonly name: string;
  readonly shared: boolean;
};

type FakeReadableFile = {
  readonly id: string;
  readonly name: string;
  readonly md5: string;
  readonly bytes: Uint8Array;
};

type Script = {
  readonly rateLimitPuts?: number;
  readonly findsBeforeError?: number;
  readonly readableFolders?: Readonly<Record<string, FakeReadableFolder>>;
};

export class FakeKeep implements KeepPort {
  readonly capabilities = {
    keep: "fake",
    contentHash: "sha256",
    checksum: "none",
    bagIt: true,
  } as const;
  readonly keepFolder = "fake-keep-folder";
  readonly calls: string[] = [];
  readonly puts: KeepCopy[] = [];
  readonly readableUploads: ReadablePutTarget[] = [];
  binRefusal: { readonly cause: string; readonly repair: string } | null = null;
  onBin: ((target: KeepBinTarget) => void) | undefined;
  readableLookError: {
    readonly cause: string;
    readonly repair: string;
  } | null = null;
  failReadableLookOnceAfter: number | null = null;
  failReadableUploadOnce = false;
  loseReadableUploadReplyOnce = false;
  dropReadableUploadOnce = false;
  searchLags = false;
  private readonly kept = new Map<string, KeptCopy>();
  private readonly binned = new Map<string, KeptCopy>();
  private readonly copies = new Map<string, KeepCopy>();
  private readonly readableFolders: Map<string, FakeReadableFolder>;
  private readonly readableByFolder = new Map<string, FakeReadableFile[]>();
  private readableMinted = 0;
  private rateLimited: number;
  private readonly findsBeforeError: number;
  private finds = 0;
  constructor(script: Script = {}) {
    this.rateLimited = script.rateLimitPuts ?? 0;
    this.findsBeforeError = script.findsBeforeError ?? Infinity;
    this.readableFolders = new Map(
      Object.entries(
        script.readableFolders ?? {
          [this.keepFolder]: { name: "Fake Keep Folder", shared: false },
        },
      ),
    );
  }
  checks(reports: Partial<Record<KeepSetupCheck, CheckReport>> = {}) {
    const lookOf = (id: KeepSetupCheck) => () => {
      const passing: CheckReport = {
        status: "pass",
        cause: `fake ${id}`,
        repair: null,
      };
      return Promise.resolve(reports[id] ?? passing);
    };
    return keepChecks({
      "keep.client.present": lookOf("keep.client.present"),
      "keep.account.signed-in": lookOf("keep.account.signed-in"),
      "keep.folder.ready": lookOf("keep.folder.ready"),
    });
  }
  ready(): Promise<Awaited<ReturnType<KeepPort["ready"]>>> {
    return Promise.resolve({ kind: "ready" });
  }
  put(copy: KeepCopy): Promise<KeptCopy> {
    this.calls.push(`put ${copy.name}`);
    if (this.rateLimited > 0) {
      this.rateLimited -= 1;
      return Promise.reject(new Error("The Keep Port is rate limited."));
    }
    this.puts.push(copy);
    const found = this.kept.get(copy.contentHash) ?? {
      name: copy.name,
      contentHash: copy.contentHash,
      place: `fake-place-${copy.contentHash.slice(0, 12)}`,
    };
    this.kept.set(copy.contentHash, found);
    this.copies.set(copy.contentHash, copy);
    return Promise.resolve(found);
  }
  find(copy: KeepCopy): Promise<KeptCopy | undefined> {
    this.calls.push(`find ${copy.contentHash}`);
    this.finds += 1;
    if (this.finds > this.findsBeforeError)
      return Promise.reject(new Error("The Keep Port lost its connection."));
    return Promise.resolve(this.kept.get(copy.contentHash));
  }
  check(target: KeepCheckTarget): Promise<KeepCheckAnswer> {
    this.calls.push(`check ${target.contentHash}`);
    const found = this.kept.get(target.contentHash);
    const stored = this.copies.get(target.contentHash);
    if (found === undefined || stored === undefined)
      return Promise.resolve({
        kind: "missing",
        place: target.place ?? null,
        paths: [],
      });
    const actual = new Map(
      keepCheckEntriesOf(stored).map((entry) => [entry.path, entry]),
    );
    const paths: {
      readonly path: string;
      readonly state: "missing" | "changed" | "in-bin";
    }[] = [];
    for (const expected of target.entries) {
      const match = actual.get(expected.path);
      if (match === undefined)
        paths.push({ path: expected.path, state: "missing" });
      else if (match.sha256 !== expected.sha256)
        paths.push({ path: expected.path, state: "changed" });
    }
    paths.sort((left, right) =>
      left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
    );
    if (paths.some((entry) => entry.state === "changed"))
      return Promise.resolve({ kind: "changed", place: found.place, paths });
    if (paths.length > 0)
      return Promise.resolve({ kind: "missing", place: found.place, paths });
    return Promise.resolve({ kind: "valid", place: found.place });
  }
  addressOf(target: KeepAddressTarget): Promise<KeepAddressAnswer> {
    this.calls.push(`link ${target.contentHash}`);
    const found = this.kept.get(target.contentHash);
    const stored = this.copies.get(target.contentHash);
    return Promise.resolve(
      found !== undefined &&
        (target.place === undefined || target.place === found.place) &&
        stored?.files.some(({ path }) => path === target.path) === true
        ? {
            kind: "found",
            link: `https://keep.example/${found.place}/${target.path}`,
          }
        : {
            kind: "not-found",
            cause: "The Keep Port holds no finished copy",
          },
    );
  }
  addUnfinished(
    contentHash: string,
    place = `fake-unfinished-${contentHash.slice(0, 12)}`,
  ): void {
    this.kept.set(contentHash, {
      name: contentHash,
      contentHash,
      place,
    });
  }
  seedReadableFile(
    folder: string,
    name: string,
    bytes: Uint8Array,
  ): FakeReadableFile {
    this.readableMinted += 1;
    const entry: FakeReadableFile = {
      id: `fake-readable-${String(this.readableMinted)}`,
      name,
      md5: md5Of(bytes),
      bytes,
    };
    const list = this.readableByFolder.get(folder) ?? [];
    list.push(entry);
    this.readableByFolder.set(folder, list);
    return entry;
  }
  deleteReadableFile(folder: string, name: string): void {
    const list = this.readableByFolder.get(folder) ?? [];
    this.readableByFolder.set(
      folder,
      list.filter((entry) => entry.name !== name),
    );
  }
  readableFilesIn(folder: string): readonly FakeReadableFile[] {
    return [...(this.readableByFolder.get(folder) ?? [])];
  }
  lookReadable(target: ReadableLookTarget): Promise<ReadableLookAnswer> {
    this.calls.push(`lookReadable ${target.folder}/${target.fileName}`);
    if (this.failReadableLookOnceAfter !== null) {
      if (this.failReadableLookOnceAfter === 0) {
        this.failReadableLookOnceAfter = null;
        return Promise.resolve({
          kind: "refused",
          cause: "Drive could not be reached for the readable copy folder",
          repair: "Run this command again once Drive is available.",
        });
      }
      this.failReadableLookOnceAfter -= 1;
    }
    if (this.readableLookError !== null)
      return Promise.resolve({ kind: "refused", ...this.readableLookError });
    const setting = target.setting ?? "memes-folder";
    const folder = this.readableFolders.get(target.folder);
    if (folder === undefined)
      return Promise.resolve({
        kind: "refused",
        cause: `Drive has no folder with the ${setting} Setting's ID`,
        repair: `Set the ${setting} Setting to the ID of a live Drive folder this account can write, then run this command again.`,
      });
    const matches = (this.readableByFolder.get(target.folder) ?? []).filter(
      (entry) =>
        entry.name === target.fileName &&
        (!this.searchLags || entry.id === target.id),
    );
    const same = matches.find((entry) => entry.md5 === target.md5);
    if (same !== undefined)
      return Promise.resolve({
        kind: "ready",
        folderName: folder.name,
        shared: folder.shared,
        file: {
          kind: "same",
          id: same.id,
          link: `https://keep.example/readable/${same.id}`,
        },
      });
    if (matches.length > 0)
      return Promise.resolve({
        kind: "ready",
        folderName: folder.name,
        shared: folder.shared,
        file: { kind: "taken" },
      });
    return Promise.resolve({
      kind: "ready",
      folderName: folder.name,
      shared: folder.shared,
      file: { kind: "free" },
    });
  }
  async putReadable(target: ReadablePutTarget): Promise<ReadablePutAnswer> {
    this.calls.push(`putReadable ${target.folder}/${target.fileName}`);
    const looked = await this.lookReadable(target);
    if (looked.kind === "refused")
      throw new Error(`${looked.cause}. ${looked.repair}`);
    switch (looked.file.kind) {
      case "same":
        return {
          id: looked.file.id,
          fileName: target.fileName,
          link: looked.file.link,
        };
      case "taken":
        throw new Error(
          `${target.fileName} is already taken in ${looked.folderName}.`,
        );
      case "free":
        break;
      default: {
        const unhandled: never = looked.file;
        return unhandled;
      }
    }
    if (this.failReadableUploadOnce) {
      this.failReadableUploadOnce = false;
      throw new Error("Drive refused the readable copy upload.");
    }
    this.readableUploads.push(target);
    const stored = this.seedReadableFile(
      target.folder,
      target.fileName,
      target.bytes,
    );
    if (this.loseReadableUploadReplyOnce) {
      this.loseReadableUploadReplyOnce = false;
      throw new Error("The Keep Port lost the upload answer.");
    }
    if (this.dropReadableUploadOnce) {
      this.dropReadableUploadOnce = false;
      this.deleteReadableFile(target.folder, target.fileName);
    }
    return {
      id: stored.id,
      fileName: target.fileName,
      link: `https://keep.example/readable/${stored.id}`,
    };
  }
  bin(target: KeepBinTarget): Promise<KeepBinAnswer> {
    this.calls.push(`bin ${target.contentHash}`);
    this.onBin?.(target);
    if (this.binRefusal !== null)
      return Promise.resolve({ kind: "refused", ...this.binRefusal });
    const live = this.kept.get(target.contentHash);
    if (live !== undefined) {
      this.kept.delete(target.contentHash);
      this.binned.set(target.contentHash, live);
      return Promise.resolve({ kind: "moved", place: live.place });
    }
    const already = this.binned.get(target.contentHash);
    if (already !== undefined)
      return Promise.resolve({ kind: "in-bin", place: already.place });
    return Promise.resolve({ kind: "missing" });
  }
}
