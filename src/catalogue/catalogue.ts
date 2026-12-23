import { readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  ArtifactKey,
  JobKey,
  artifactKindOf,
  artifactKinds,
} from "../artifact/rules.ts";
import type { ArtifactKind, Stage } from "../artifact/rules.ts";
import { EpisodeGuid, FeedName } from "../episode/rules.ts";
import type { EpisodeStage } from "../episode/rules.ts";
import type { StudioSettings } from "../studio/rules.ts";
import { fieldOf, layerNameOf, settingNameOf } from "../settings/rules.ts";
import type {
  KindSettings,
  PackReference,
  ResolvedSetting,
  ResolvedSettings,
} from "../settings/rules.ts";
import {
  createCatalogueBytes,
  jsonBytes,
  readCatalogueBytes,
  readCatalogueJson,
  textOf,
  writeCatalogueBytes,
} from "./store.ts";
import type { BytesRead } from "./store.ts";

export type Loaded<T> =
  | { readonly kind: "found"; readonly value: T }
  | { readonly kind: "missing" }
  | { readonly kind: "unreadable"; readonly reason: string };

type JobRecord = {
  readonly requestKey: string;
  readonly jobKey: JobKey | null;
  readonly studio: string;
  readonly sourceSha256: string;
  readonly studioSettings: StudioSettings;
};

type SourceProvenance = {
  readonly sourceName: string;
  readonly sourceSha256: string;
  readonly studio: string;
  readonly settings: ResolvedSettings;
};

type KeptRecord = {
  readonly name: string;
  readonly contentHash: string;
};

type AudioOverviewParts = {
  readonly kind: "audio-overview";
  readonly jobKey: JobKey;
  readonly audioSha256: string;
  readonly provenance: SourceProvenance;
};

export type ArtifactRecord = {
  readonly key: ArtifactKey;
  readonly stage: Stage;
  readonly kept: KeptRecord | null;
} & AudioOverviewParts;

type EpisodeRecord = {
  readonly feed: FeedName;
  readonly artifactKey: ArtifactKey;
  readonly guid: EpisodeGuid;
  readonly stage: EpisodeStage;
  readonly audioAddress: string;
};

function parseSetting(
  raw: unknown,
  kind: KindSettings,
): ResolvedSetting | undefined {
  const name = settingNameOf(textOf(raw, "name") ?? "", kind);
  const layer = layerNameOf(textOf(raw, "layer") ?? "");
  const value = textOf(raw, "value");
  const from = textOf(raw, "from");
  if (!name || !layer || value === undefined || from === undefined)
    return undefined;
  return { name, value, layer, from };
}

function parseReference(raw: unknown): PackReference | undefined {
  if (typeof raw !== "string") return undefined;
  const match = /^([a-z][a-z0-9-]*)@([1-9][0-9]*)$/.exec(raw);
  const name = match?.[1];
  const version = Number(match?.[2]);
  return name && Number.isSafeInteger(version)
    ? `${name}@${version}`
    : undefined;
}

function parseSettings(
  raw: unknown,
  kind: KindSettings,
): ResolvedSettings | undefined {
  const archetype = textOf(raw, "archetype");
  const profile = fieldOf(raw, "profile");
  const rawValues = fieldOf(raw, "values");
  const rawReferences = fieldOf(raw, "packReferences");
  if (
    archetype === undefined ||
    (profile !== null && typeof profile !== "string") ||
    !Array.isArray(rawValues) ||
    !Array.isArray(rawReferences)
  )
    return undefined;
  const values = rawValues.map((value) => parseSetting(value, kind));
  const packReferences = rawReferences.map(parseReference);
  if (values.includes(undefined) || packReferences.includes(undefined))
    return undefined;
  return {
    archetype,
    profile,
    values: values.filter((item) => item !== undefined),
    packReferences: packReferences.filter((item) => item !== undefined),
  };
}

function parseProvenance(
  raw: unknown,
  kind: ArtifactKind,
): SourceProvenance | undefined {
  const sourceName = textOf(raw, "sourceName");
  const sourceSha256 = textOf(raw, "sourceSha256");
  const studio = textOf(raw, "studio");
  const settings = parseSettings(
    fieldOf(raw, "settings"),
    artifactKinds[kind].settings,
  );
  if (!sourceName || !sourceSha256 || !studio || !settings) return undefined;
  return { sourceName, sourceSha256, studio, settings };
}

function parseKept(raw: unknown): KeptRecord | null | undefined {
  if (raw === null) return null;
  const name = textOf(raw, "name");
  const contentHash = textOf(raw, "contentHash");
  return name && contentHash ? { name, contentHash } : undefined;
}

function parseArtifact(raw: unknown): ArtifactRecord | undefined {
  const rawKind = fieldOf(raw, "kind");
  const kind =
    rawKind === undefined ? "audio-overview" : artifactKindOf(rawKind);
  if (kind === undefined) return undefined;
  const key = ArtifactKey.parse(textOf(raw, "key") ?? "");
  const jobKey = JobKey.parse(textOf(raw, "jobKey") ?? "");
  const stage = textOf(raw, "stage");
  const audioSha256 = textOf(raw, "audioSha256");
  const provenance = parseProvenance(fieldOf(raw, "provenance"), kind);
  const kept = parseKept(fieldOf(raw, "kept"));
  if (
    !key.ok ||
    !jobKey.ok ||
    (stage !== "preview" && stage !== "final") ||
    !audioSha256 ||
    !provenance ||
    kept === undefined
  )
    return undefined;
  return {
    key: key.value,
    kind,
    jobKey: jobKey.value,
    stage,
    audioSha256,
    provenance,
    kept,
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
    belongs: (value: T) => boolean = () => true,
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
  private artifactPath(id: ArtifactKey): string {
    return join(this.root, "artifacts", `${id.text}.json`);
  }
  audioPath(id: ArtifactKey, stage: Stage): string {
    return join(this.root, "artifacts", `${id.text}.${stage}.audio`);
  }
  sourcePath(id: ArtifactKey): string {
    return join(this.root, "artifacts", `${id.text}.source.md`);
  }
  private guidPath(feed: FeedName, id: ArtifactKey): string {
    return join(this.root, "episodes", feed.text, `${id.text}.guid.json`);
  }
  private episodePath(feed: FeedName, id: ArtifactKey): string {
    return join(this.root, "episodes", feed.text, `${id.text}.json`);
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
      jsonBytes({
        key: record.key.text,
        kind: record.kind,
        stage: record.stage,
        jobKey: record.jobKey.text,
        audioSha256: record.audioSha256,
        provenance: record.provenance,
        kept: record.kept,
      }),
    );
  }

  readBytes(path: string): BytesRead {
    return readCatalogueBytes(this.root, path);
  }
  writeBytes(path: string, bytes: Uint8Array): Promise<void> {
    return writeCatalogueBytes(this.root, path, bytes);
  }

  guid(feed: FeedName, id: ArtifactKey): Loaded<EpisodeGuid> {
    return this.load(this.guidPath(feed, id), (raw) => {
      const parsed = EpisodeGuid.parse(textOf(raw, "guid") ?? "");
      return parsed.ok &&
        textOf(raw, "feed") === feed.text &&
        textOf(raw, "artifactKey") === id.text
        ? parsed.value
        : undefined;
    });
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

  async list(): Promise<
    | {
        readonly kind: "listed";
        readonly jobs: readonly Loaded<JobRecord>[];
        readonly artifacts: readonly Loaded<ArtifactRecord>[];
        readonly episodes: readonly Loaded<EpisodeRecord>[];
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
        .filter(
          (entry) => entry.endsWith(".json") && !entry.endsWith(".guid.json"),
        )
        .toSorted()
        .map((entry) => {
          const path = join(folder, entry);
          return this.load(path, parse, (value) => pathOf(value) === path);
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
    return { kind: "listed", jobs, artifacts, episodes };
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
