import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { ArtifactKey, JobKey } from "../artifact/rules.ts";
import type { RunKey, Stage } from "../artifact/rules.ts";
import { EpisodeGuid, FeedName } from "../episode/rules.ts";
import type { EpisodeStage } from "../episode/rules.ts";
import type { StudioSettings } from "../studio/rules.ts";
import { fieldOf } from "../pack/rules.ts";
import { artifactJson, parseArtifact } from "./artifact-record.ts";
import type { ArtifactRecord } from "./artifact-record.ts";
import { keepPlaceJson, parseKeepPlace } from "./kept-record.ts";
import type { KeepPlace } from "./kept-record.ts";
import { parseRun, runJson } from "./run-record.ts";
import type { RunRecord } from "./run-record.ts";
import {
  createCatalogueBytes,
  jsonBytes,
  readCatalogueBytes,
  readCatalogueJson,
  textOf,
  writeCatalogueBytes,
} from "./store.ts";
import type { BytesRead } from "./store.ts";

export type { ArtifactRecord } from "./artifact-record.ts";

export type Loaded<T> =
  | { readonly kind: "found"; readonly value: T }
  | { readonly kind: "missing" }
  | {
      readonly kind: "unreadable";
      readonly reason: string;
      readonly path?: string;
    };

type JobRecord = {
  readonly requestKey: string;
  readonly jobKey: JobKey | null;
  readonly studio: string;
  readonly sourceSha256: string;
  readonly studioSettings: StudioSettings;
};

type EpisodeRecord = {
  readonly feed: FeedName;
  readonly artifactKey: ArtifactKey;
  readonly guid: EpisodeGuid;
  readonly stage: EpisodeStage;
  readonly audioAddress: string;
};

type GuidRecord = {
  readonly feed: FeedName;
  readonly artifactKey: ArtifactKey;
  readonly guid: EpisodeGuid;
};

function parseGuidRecord(raw: unknown): GuidRecord | undefined {
  const feed = FeedName.parse(textOf(raw, "feed") ?? "");
  const artifactKey = ArtifactKey.parse(textOf(raw, "artifactKey") ?? "");
  const guid = EpisodeGuid.parse(textOf(raw, "guid") ?? "");
  if (!feed.ok || !artifactKey.ok || !guid.ok) return undefined;
  return {
    feed: feed.value,
    artifactKey: artifactKey.value,
    guid: guid.value,
  };
}

function parseEpisode(raw: unknown): EpisodeRecord | undefined {
  const feed = FeedName.parse(textOf(raw, "feed") ?? "");
  const artifactKey = ArtifactKey.parse(textOf(raw, "artifactKey") ?? "");
  const guid = EpisodeGuid.parse(textOf(raw, "guid") ?? "");
  const stage = textOf(raw, "stage");
  const audioAddress = textOf(raw, "audioAddress");
  if (
    !feed.ok ||
    !artifactKey.ok ||
    !guid.ok ||
    (stage !== "published" && stage !== "withdrawn") ||
    audioAddress === undefined
  )
    return undefined;
  return {
    feed: feed.value,
    artifactKey: artifactKey.value,
    guid: guid.value,
    stage,
    audioAddress,
  };
}

function parseStudioSettings(raw: unknown): StudioSettings | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return undefined;
  const entries = Object.entries(raw);
  return entries.every(([, value]) => typeof value === "string")
    ? Object.fromEntries(entries.map(([name, value]) => [name, String(value)]))
    : undefined;
}

function parseJob(raw: unknown): JobRecord | undefined {
  const requestKey = textOf(raw, "requestKey");
  const rawJobKey = fieldOf(raw, "jobKey");
  const jobKey = JobKey.parse(typeof rawJobKey === "string" ? rawJobKey : "");
  const studio = textOf(raw, "studio");
  const sourceSha256 = textOf(raw, "sourceSha256");
  const studioSettings = parseStudioSettings(fieldOf(raw, "studioSettings"));
  if (
    !requestKey ||
    (rawJobKey !== null && !jobKey.ok) ||
    !studio ||
    !sourceSha256 ||
    !studioSettings
  )
    return undefined;
  return {
    requestKey,
    jobKey: jobKey.ok ? jobKey.value : null,
    studio,
    sourceSha256,
    studioSettings,
  };
}

export class Catalogue {
  readonly root: string;
  constructor(root: string) {
    this.root = root;
  }

  private load<T>(
    path: string,
    parse: (raw: unknown) => T | undefined,
    belongs: (value: T) => boolean,
  ): Loaded<T> {
    const read = readCatalogueJson(this.root, path);
    if (read.kind !== "read") return read;
    const value = parse(read.value);
    if (value === undefined)
      return {
        kind: "unreadable",
        reason: `${path} is not a catalogue record`,
      };
    return belongs(value)
      ? { kind: "found", value }
      : {
          kind: "unreadable",
          reason: `${path} holds the record of a different key`,
        };
  }

  private jobPath(requestKey: string): string {
    return join(this.root, "jobs", `${requestKey.replace(":", ".")}.json`);
  }
  artifactPath(id: ArtifactKey): string {
    return join(this.root, "artifacts", `${id.text}.json`);
  }
  audioPath(id: ArtifactKey, stage: Stage): string {
    return join(this.root, "artifacts", `${id.text}.${stage}.audio`);
  }
  sourcePath(id: ArtifactKey): string {
    return join(this.root, "artifacts", `${id.text}.source.md`);
  }
  imagePath(id: ArtifactKey, stage: Stage): string {
    return join(this.root, "artifacts", `${id.text}.${stage}.png`);
  }
  referencePath(id: ArtifactKey, index: number): string {
    return join(
      this.root,
      "artifacts",
      `${id.text}.reference.${String(index)}.png`,
    );
  }
  descriptionPath(id: ArtifactKey): string {
    return join(this.root, "artifacts", `${id.text}.description.txt`);
  }
  conceptPath(id: ArtifactKey): string {
    return join(this.root, "concepts", `${id.text}.json`);
  }
  runPath(run: RunKey): string {
    return join(this.root, "runs", `${run.text}.json`);
  }
  private guidPath(feed: FeedName, id: ArtifactKey): string {
    return join(this.root, "episodes", feed.text, `${id.text}.guid.json`);
  }
  private episodePath(feed: FeedName, id: ArtifactKey): string {
    return join(this.root, "episodes", feed.text, `${id.text}.json`);
  }
  keepPlacePath(contentHash: string): string {
    return join(this.root, "keep-places", `${contentHash}.json`);
  }

  job(requestKey: string): Loaded<JobRecord> {
    return this.load(
      this.jobPath(requestKey),
      parseJob,
      (job) => job.requestKey === requestKey,
    );
  }
  writeJob(job: JobRecord): Promise<void> {
    return writeCatalogueBytes(
      this.root,
      this.jobPath(job.requestKey),
      jsonBytes({
        requestKey: job.requestKey,
        jobKey: job.jobKey?.text ?? null,
        studio: job.studio,
        sourceSha256: job.sourceSha256,
        studioSettings: job.studioSettings,
      }),
    );
  }

  artifact(id: ArtifactKey): Loaded<ArtifactRecord> {
    return this.load(
      this.artifactPath(id),
      parseArtifact,
      (artifact) => artifact.key.text === id.text,
    );
  }
  writeArtifact(record: ArtifactRecord): Promise<void> {
    return writeCatalogueBytes(
      this.root,
      this.artifactPath(record.key),
      jsonBytes(artifactJson(record)),
    );
  }

  run(run: RunKey): Loaded<RunRecord> {
    return this.load(
      this.runPath(run),
      parseRun,
      (record) => record.run.text === run.text,
    );
  }
  createRun(record: RunRecord): Promise<"created" | "exists"> {
    return createCatalogueBytes(
      this.root,
      this.runPath(record.run),
      jsonBytes(runJson(record)),
    );
  }
  writeRun(record: RunRecord): Promise<void> {
    return writeCatalogueBytes(
      this.root,
      this.runPath(record.run),
      jsonBytes(runJson(record)),
    );
  }

  readBytes(path: string): BytesRead {
    return readCatalogueBytes(this.root, path);
  }
  writeBytes(path: string, bytes: Uint8Array): Promise<void> {
    return writeCatalogueBytes(this.root, path, bytes);
  }

  createDescription(
    id: ArtifactKey,
    description: string,
  ): Promise<"created" | "exists"> {
    return createCatalogueBytes(
      this.root,
      this.descriptionPath(id),
      new TextEncoder().encode(description),
    );
  }

  guid(feed: FeedName, id: ArtifactKey): Loaded<EpisodeGuid> {
    const record = this.load(
      this.guidPath(feed, id),
      parseGuidRecord,
      (value) =>
        value.feed.text === feed.text && value.artifactKey.text === id.text,
    );
    return record.kind === "found"
      ? { kind: "found", value: record.value.guid }
      : record;
  }
  createGuid(
    feed: FeedName,
    key: ArtifactKey,
    guid: EpisodeGuid,
  ): Promise<"created" | "exists"> {
    return createCatalogueBytes(
      this.root,
      this.guidPath(feed, key),
      jsonBytes({ feed: feed.text, artifactKey: key.text, guid: guid.text }),
    );
  }

  episode(feed: FeedName, id: ArtifactKey): Loaded<EpisodeRecord> {
    return this.load(
      this.episodePath(feed, id),
      parseEpisode,
      (episode) =>
        episode.feed.text === feed.text && episode.artifactKey.text === id.text,
    );
  }
  writeEpisode(record: EpisodeRecord): Promise<void> {
    return writeCatalogueBytes(
      this.root,
      this.episodePath(record.feed, record.artifactKey),
      jsonBytes({
        feed: record.feed.text,
        artifactKey: record.artifactKey.text,
        guid: record.guid.text,
        stage: record.stage,
        audioAddress: record.audioAddress,
      }),
    );
  }

  keepPlace(contentHash: string): Loaded<KeepPlace> {
    return this.load(
      this.keepPlacePath(contentHash),
      parseKeepPlace,
      (record) => record.contentHash === contentHash,
    );
  }
  createKeepPlace(record: KeepPlace): Promise<"created" | "exists"> {
    return createCatalogueBytes(
      this.root,
      this.keepPlacePath(record.contentHash),
      jsonBytes(keepPlaceJson(record)),
    );
  }

  async folderNames(folder: "runs" | "artifacts" | "sent"): Promise<
    | { readonly kind: "listed"; readonly names: readonly string[] }
    | {
        readonly kind: "unlisted";
        readonly folder: string;
        readonly code: string;
      }
  > {
    const path = join(this.root, folder);
    try {
      return { kind: "listed", names: await readdir(path) };
    } catch (error) {
      const code: unknown = Reflect.get(Object(error), "code");
      if (code === "ENOENT") return { kind: "listed", names: [] };
      if (typeof code === "string")
        return { kind: "unlisted", folder: `catalogue/${folder}`, code };
      throw error;
    }
  }

  async list(): Promise<
    | {
        readonly kind: "listed";
        readonly jobs: readonly Loaded<JobRecord>[];
        readonly artifacts: readonly Loaded<ArtifactRecord>[];
        readonly episodes: readonly Loaded<EpisodeRecord>[];
        readonly guids: readonly Loaded<GuidRecord>[];
      }
    | {
        readonly kind: "unlisted";
        readonly folder: string;
        readonly code: string;
      }
  > {
    const records = async <T>(
      name: string,
      parse: (raw: unknown) => T | undefined,
      pathOf: (value: T) => string,
      match: (entry: string) => boolean = (entry) =>
        entry.endsWith(".json") && !entry.endsWith(".guid.json"),
    ): Promise<Loaded<T>[] | string> => {
      const folder = join(this.root, name);
      const entries = await readdir(folder, { recursive: true }).catch(
        (error: unknown) => {
          const code: unknown = Reflect.get(Object(error), "code");
          if (code === "ENOENT") return [];
          if (typeof code === "string") return code;
          throw error;
        },
      );
      if (typeof entries === "string") return entries;
      return entries
        .filter(match)
        .toSorted()
        .map((entry) => {
          const path = join(folder, entry);
          const loaded = this.load(
            path,
            parse,
            (value) => pathOf(value) === path,
          );
          return loaded.kind === "unreadable"
            ? { ...loaded, path: entry }
            : loaded;
        });
    };
    const unlisted = (folder: string, code: string) =>
      ({ kind: "unlisted", folder: `catalogue/${folder}`, code }) as const;
    const jobs = await records("jobs", parseJob, (job) =>
      this.jobPath(job.requestKey),
    );
    if (typeof jobs === "string") return unlisted("jobs", jobs);
    const artifacts = await records("artifacts", parseArtifact, (artifact) =>
      this.artifactPath(artifact.key),
    );
    if (typeof artifacts === "string") return unlisted("artifacts", artifacts);
    const episodes = await records("episodes", parseEpisode, (episode) =>
      this.episodePath(episode.feed, episode.artifactKey),
    );
    if (typeof episodes === "string") return unlisted("episodes", episodes);
    const guids = await records(
      "episodes",
      parseGuidRecord,
      (record) => this.guidPath(record.feed, record.artifactKey),
      (entry) => entry.endsWith(".guid.json"),
    );
    if (typeof guids === "string") return unlisted("episodes", guids);
    return { kind: "listed", jobs, artifacts, episodes, guids };
  }
}

export function artifactIn(
  catalogue: Catalogue,
  rawId: string,
):
  | { readonly ok: true; readonly artifact: ArtifactRecord }
  | {
      readonly ok: false;
      readonly causeCode: "DOMAIN_ARTIFACT_UNKNOWN" | "DOMAIN_STATE_UNREADABLE";
      readonly message: string;
    } {
  const id = ArtifactKey.parse(rawId);
  if (!id.ok)
    return {
      ok: false,
      causeCode: "DOMAIN_ARTIFACT_UNKNOWN",
      message: `${id.cause}. ${id.repair}`,
    };
  const found = catalogue.artifact(id.value);
  switch (found.kind) {
    case "found":
      return { ok: true, artifact: found.value };
    case "missing":
      return {
        ok: false,
        causeCode: "DOMAIN_ARTIFACT_UNKNOWN",
        message: `No Artifact ${id.value.text} is in user state.`,
      };
    case "unreadable":
      return {
        ok: false,
        causeCode: "DOMAIN_STATE_UNREADABLE",
        message: found.reason,
      };
    default: {
      const unhandled: never = found;
      return unhandled;
    }
  }
}
