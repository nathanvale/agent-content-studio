import type { ProgramRequest, ProgramResult } from "agent-cli-kernel";
import type { RunKey } from "../artifact/rules.ts";
import type {
  ConceptRequest,
  ConceptSize,
  RequestContent,
} from "../concept/rules.ts";
import type { EpisodeGuid, FeedName } from "../episode/rules.ts";
import type { KeepCopy } from "../keep/rules.ts";
import type { Parsed } from "../settings/rules.ts";
import type { Job, SignInState, StudioSettings } from "../studio/rules.ts";

export interface SignInPort {
  check(): Promise<SignInState>;
}

export type JobRequest = {
  readonly requestKey: string;
  readonly sourceName: string;
  readonly sourceText: string;
  readonly settings: StudioSettings;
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

type ConceptStudioCapabilities = {
  readonly studio: string;
  readonly estimateUsCents: Readonly<Record<ConceptSize, number>>;
};

type PictureUsage = { readonly usCents: number };

export type ConceptCause = {
  readonly causeCode: string;
  readonly message: string;
  readonly sent: boolean;
  readonly paid: "yes" | "no" | "unknown";
};

export type ConceptLook =
  | { readonly kind: "not-sent" }
  | { readonly kind: "drawing" }
  | ({ readonly kind: "in-doubt" } & ConceptCause)
  | {
      readonly kind: "blocked";
      readonly stage: "input" | "output" | null;
      readonly categories: readonly string[];
    }
  | ({
      readonly kind: "failed";
      readonly usage: PictureUsage | null;
    } & ConceptCause)
  | {
      readonly kind: "done";
      readonly picture: Uint8Array;
      readonly sent: RequestContent;
      readonly usage: PictureUsage;
    };

export type ConceptResult =
  | ConceptLook
  | {
      readonly kind: "refused";
      readonly cause: string;
      readonly repair: string;
    };

export interface ConceptStudioPort {
  readonly capabilities: ConceptStudioCapabilities;
  look(run: RunKey): Promise<ConceptLook>;
  draw(request: ConceptRequest, signal: AbortSignal): Promise<ConceptResult>;
}

export interface CredentialGrant {
  readonly credential: string;
  deliver(into: (secret: string) => void): void;
}

type CredentialLease =
  | { readonly kind: "granted"; readonly grant: CredentialGrant }
  | { readonly kind: "missing"; readonly credential: string };

export interface CredentialsPort {
  lease(credential: string): Promise<CredentialLease>;
}

type EpisodeAudio = {
  readonly feed: FeedName;
  readonly guid: EpisodeGuid;
  readonly title: string;
  readonly audio: Uint8Array;
};

type PublishedEpisode = {
  readonly feed: FeedName;
  readonly guid: EpisodeGuid;
  readonly audioAddress: string;
};

export interface PublishPort {
  readonly credential: string;
  hasFeed(feed: FeedName): Promise<boolean>;
  publish(
    episode: EpisodeAudio,
    grant: CredentialGrant,
  ): Promise<PublishedEpisode>;
  find(
    feed: FeedName,
    guid: EpisodeGuid,
  ): Promise<PublishedEpisode | undefined>;
}

type KeptCopy = {
  readonly name: string;
  readonly contentHash: string;
};

type KeepCapabilities = {
  readonly keep: string;
  readonly contentHash: "sha256";
  readonly checksum: "md5" | "none";
  readonly bagIt: boolean;
};

type KeepReadiness =
  | { readonly kind: "ready" }
  | {
      readonly kind: "refused";
      readonly cause: string;
      readonly repair: string;
    };

export interface KeepPort {
  readonly capabilities: KeepCapabilities;
  ready(): Promise<KeepReadiness>;
  put(copy: KeepCopy): Promise<KeptCopy>;
  find(contentHash: string): Promise<KeptCopy | undefined>;
}

export type Adapter<P> =
  | { readonly kind: "ready"; readonly port: P }
  | { readonly kind: "missing"; readonly module: string };

type KeepSetting = Parsed<{
  readonly name: string;
  readonly value: string;
  readonly layer: "user";
  readonly from: string;
}>;

type KeepPrograms = {
  readonly inspect: (request: ProgramRequest) => Promise<ProgramResult>;
  readonly write: (request: ProgramRequest) => Promise<ProgramResult>;
};

export type Ports = {
  readonly signIn: Adapter<SignInPort>;
  readonly studio: Adapter<StudioPort>;
  readonly conceptStudio: Adapter<ConceptStudioPort>;
  readonly credentials: Adapter<CredentialsPort>;
  readonly publish: Adapter<PublishPort>;
  readonly keep:
    | Adapter<KeepPort>
    | {
        readonly kind: "per-run";
        readonly module: string;
        settings(): readonly KeepSetting[];
        make(programs: KeepPrograms): Parsed<KeepPort>;
      }
    | {
        readonly kind: "client";
        readonly module: string;
        settings(): readonly KeepSetting[];
        make(): Parsed<KeepPort>;
      };
};
