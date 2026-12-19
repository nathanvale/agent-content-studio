import type { JobKey } from "../artifact/rules.ts";
import type { EpisodeGuid, FeedName } from "../episode/rules.ts";
import type { ResolvedSettings } from "../settings/rules.ts";

type SignInState =
  | { readonly kind: "signed-in"; readonly account: string }
  | { readonly kind: "expired"; readonly account: string }
  | { readonly kind: "signed-out" };

export interface SignInPort {
  check(): Promise<SignInState>;
}

export type JobRequest = {
  readonly requestKey: string;
  readonly sourceName: string;
  readonly sourceText: string;
  readonly settings: ResolvedSettings;
};

export type Job =
  | {
      readonly state: "queued" | "running";
      readonly id: JobKey;
      readonly requestKey: string;
    }
  | {
      readonly state: "completed";
      readonly id: JobKey;
      readonly requestKey: string;
      readonly audio: Uint8Array;
    }
  | {
      readonly state: "failed";
      readonly id: JobKey;
      readonly requestKey: string;
      readonly reason: string;
    };

type StudioCapabilities = {
  readonly studio: string;
  readonly concurrentJobLimit: number;
};

export interface StudioPort {
  readonly capabilities: StudioCapabilities;
  activeJobs(): Promise<readonly Job[]>;
  findJob(requestKey: string): Promise<Job | undefined>;
  createJob(request: JobRequest): Promise<Job>;
}

export interface CredentialGrant {
  readonly credential: string;
}

type CredentialLease =
  | { readonly kind: "granted"; readonly grant: CredentialGrant }
  | { readonly kind: "missing"; readonly credential: string };

export interface CredentialsPort {
  lease(credential: string): Promise<CredentialLease>;
}

type EpisodeRelease = {
  readonly feed: FeedName;
  readonly guid: EpisodeGuid;
  readonly title: string;
  readonly audio: Uint8Array;
};

type ReleasedEpisode = {
  readonly feed: FeedName;
  readonly guid: EpisodeGuid;
  readonly audioAddress: string;
};

export interface PublishPort {
  readonly credential: string;
  hasFeed(feed: FeedName): Promise<boolean>;
  release(
    episode: EpisodeRelease,
    grant: CredentialGrant,
  ): Promise<ReleasedEpisode>;
  find(feed: FeedName, guid: EpisodeGuid): Promise<ReleasedEpisode | undefined>;
}

export type KeepEntry = { readonly path: string; readonly bytes: Uint8Array };

export type KeepBag = {
  readonly name: string;
  readonly contentHash: string;
  readonly files: readonly KeepEntry[];
};

type KeptBag = {
  readonly name: string;
  readonly contentHash: string;
};

export interface KeepPort {
  put(pack: KeepBag): Promise<KeptBag>;
  find(contentHash: string): Promise<KeptBag | undefined>;
}

export type Adapter<P> =
  | { readonly kind: "ready"; readonly port: P }
  | { readonly kind: "missing"; readonly module: string };

export type Ports = {
  readonly signIn: Adapter<SignInPort>;
  readonly studio: Adapter<StudioPort>;
  readonly credentials: Adapter<CredentialsPort>;
  readonly publish: Adapter<PublishPort>;
  readonly keep: Adapter<KeepPort>;
};
