import type { ProgramRequest, ProgramResult } from "agent-cli-kernel";
import type { RunKey } from "../artifact/rules.ts";
import type {
  ImageRequest,
  ImageSize,
  RequestContent,
} from "../concept/rules.ts";
import type {
  InfographicStudioPlan,
  NoteRequest,
  OutlineRequest,
} from "../infographic/rules.ts";
import type { EpisodeGuid, FeedName } from "../episode/rules.ts";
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
} from "../keep/rules.ts";
import type { Parsed } from "../pack/rules.ts";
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

type DrawingStudioCapabilities = {
  readonly kind: "draw";
  readonly studio: string;
  readonly estimateUsCents: Readonly<Record<ImageSize, number>>;
};

export type HandedInStudioCapabilities = {
  readonly kind: "hand-in";
  readonly folder: string;
};

type ImageStudioCapabilities =
  | DrawingStudioCapabilities
  | HandedInStudioCapabilities;

export type ImageUsage = {
  readonly usCents: number;
  readonly costFrom: "usage" | "estimate";
};

export type ImageYes = {
  readonly sha256: string;
  readonly planText: string;
};

export type ImageCause = {
  readonly causeCode: string;
  readonly message: string;
  readonly sent: boolean | "unknown";
  readonly paid: "yes" | "no" | "unknown";
};

type DrawnImageDone = {
  readonly kind: "done";
  readonly form: "drawn";
  readonly image: Uint8Array;
  readonly sent: RequestContent;
  readonly usage: ImageUsage;
};

type HandedInImageDone = {
  readonly kind: "done";
  readonly form: "handed-in";
  readonly image: Uint8Array;
};

type ImageWaiting = {
  readonly kind: "waiting";
  readonly message: string;
  readonly repair: string;
};

type DrawingImageLook =
  | { readonly kind: "not-sent" }
  | { readonly kind: "drawing" }
  | ({ readonly kind: "in-doubt" } & ImageCause)
  | {
      readonly kind: "blocked";
      readonly stage: "input" | "output" | null;
      readonly categories: readonly string[];
    }
  | ({
      readonly kind: "failed";
      readonly usage: ImageUsage | null;
    } & ImageCause)
  | DrawnImageDone;

export type HandedInImageLook = ImageWaiting | HandedInImageDone;

export type ImageLook = DrawingImageLook | HandedInImageLook;

type DrawingImageResult =
  | DrawingImageLook
  | {
      readonly kind: "refused";
      readonly cause: string;
      readonly repair: string;
    };

export type HandedInImageResult = HandedInImageLook;

export type ImageResult = DrawingImageResult | HandedInImageResult;

export type ImageRemoveAnswer =
  | { readonly kind: "cleared"; readonly left: readonly string[] }
  | { readonly kind: "missing" }
  | { readonly kind: "left"; readonly path: string }
  | {
      readonly kind: "busy";
      readonly cause: string;
      readonly repair: string;
    }
  | {
      readonly kind: "refused";
      readonly path: string;
      readonly cause: string;
      readonly repair: string;
    };

export type ProgramStart = (request: ProgramRequest) => Promise<ProgramResult>;

export type ImageStudioHeld =
  | { readonly busy: false }
  | { readonly busy: true; readonly cause: string };

export type DrawProblem = {
  readonly cause: string;
  readonly repair: string;
};

export interface ImageStudioPort {
  readonly capabilities: ImageStudioCapabilities;
  readonly drawProblem?: DrawProblem | null;
  look(run: RunKey): Promise<ImageLook>;
  draw(
    request: ImageRequest,
    yes: ImageYes,
    signal: AbortSignal,
    start?: ProgramStart,
  ): Promise<ImageResult>;
  remove(run: RunKey): Promise<ImageRemoveAnswer>;
  hasRunFolder(run: RunKey): Promise<boolean>;
  busy(): Promise<ImageStudioHeld>;
}

export type RecordedImageStudio = Pick<
  ImageStudioPort,
  "capabilities" | "look" | "remove" | "hasRunFolder" | "busy"
>;

type InfographicEnding =
  | { readonly kind: "drawing" }
  | {
      readonly kind: "done";
      readonly image: Uint8Array;
      readonly usage: ImageUsage | null;
    }
  | { readonly kind: "blocked"; readonly cause: string }
  | ({
      readonly kind: "failed";
      readonly usage: ImageUsage | null;
      readonly sent: true;
    } & Omit<ImageCause, "sent">)
  | ({ readonly kind: "in-doubt" } & ImageCause);

export type InfographicLook = InfographicEnding | { readonly kind: "not-sent" };

export type InfographicAnswer =
  | InfographicEnding
  | {
      readonly kind: "not-taken";
      readonly cause: string;
      readonly repair: string;
    }
  | { readonly kind: "limit"; readonly until: string | null }
  | { readonly kind: "sign-in"; readonly repair: string };

type InfographicStudio<Takes extends string, Request> = {
  readonly takes: Takes;
  readonly studio: string;
  readonly madeBy: "real" | "fake";
  readonly styles: readonly string[];
  readonly drawProblem?: DrawProblem | null;
  plan(request: Request): InfographicStudioPlan;
  look(run: RunKey): Promise<InfographicLook>;
  draw(
    run: RunKey,
    request: Request,
    yes: ImageYes,
    signal: AbortSignal,
    start?: ProgramStart,
  ): Promise<InfographicAnswer>;
};

export type NoteInfographicStudio = InfographicStudio<"note", NoteRequest>;

export type OutlineInfographicStudio = InfographicStudio<
  "outline",
  OutlineRequest
>;

export type InfographicStudioPort =
  | NoteInfographicStudio
  | OutlineInfographicStudio;

export const namedInfographicStudios = ["openai"] as const;

type NamedInfographicStudio = (typeof namedInfographicStudios)[number];

export interface CredentialGrant {
  readonly credential: string;
  deliver(into: (secret: string) => void): void;
}

type CredentialLease =
  | { readonly kind: "granted"; readonly grant: CredentialGrant }
  | { readonly kind: "missing"; readonly credential: string };

type ProgramRunRequest = {
  readonly program: string;
  readonly credential: string;
  readonly longerThanMilliseconds: number;
  readonly signal: AbortSignal;
  readonly start?: ProgramStart;
};

export type ProgramRunResult =
  | { readonly kind: "ended" }
  | { readonly kind: "stopped"; readonly by: "limit" | "signal" }
  | { readonly kind: "missing"; readonly credential: string }
  | {
      readonly kind: "refused";
      readonly cause: string;
      readonly repair: string;
    };

export interface CredentialsPort {
  lease(credential: string): Promise<CredentialLease>;
  runProgram(request: ProgramRunRequest): Promise<ProgramRunResult>;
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
  readonly place: string;
};

type KeepCapabilities = {
  readonly keep: string;
  readonly contentHash: "sha256";
  readonly checksum: "md5" | "none";
  readonly bagIt: boolean;
};

type KeepFolderProblem = "missing" | "not-folder" | "read-only" | "in-bin";

type KeepReadiness =
  | { readonly kind: "ready" }
  | {
      readonly kind: "refused";
      readonly cause: string;
      readonly repair: string;
      readonly folderProblem?: KeepFolderProblem;
    };

export interface KeepPort {
  readonly capabilities: KeepCapabilities;
  readonly keepFolder?: string;
  ready(folder?: string): Promise<KeepReadiness>;
  refusalFor?(
    copy: KeepCopy,
  ): { readonly cause: string; readonly repair: string } | null;
  put(copy: KeepCopy, folder?: string): Promise<KeptCopy>;
  find(copy: KeepCopy): Promise<KeptCopy | undefined>;
  check(target: KeepCheckTarget): Promise<KeepCheckAnswer>;
  bin(target: KeepBinTarget): Promise<KeepBinAnswer>;
  addressOf?(target: KeepAddressTarget): Promise<KeepAddressAnswer>;
  lookReadable?(target: ReadableLookTarget): Promise<ReadableLookAnswer>;
  putReadable?(target: ReadablePutTarget): Promise<ReadablePutAnswer>;
}

export type Adapter<P> =
  | { readonly kind: "ready"; readonly port: P }
  | {
      readonly kind: "missing";
      readonly module: string;
      readonly cause?: string;
    };

type KeepSetting = Parsed<{
  readonly name: string;
  readonly value: string;
  readonly layer: "user";
  readonly from: string;
}>;

type KeepPrograms = {
  readonly inspect: ProgramStart;
  readonly write: ProgramStart;
};

type InfographicStudioAdapter =
  | Adapter<InfographicStudioPort>
  | {
      readonly kind: "per-run";
      readonly module: string;
      make(inspect: ProgramStart): InfographicStudioPort;
    };

export type Ports = {
  readonly signIn:
    | Adapter<SignInPort>
    | {
        readonly kind: "per-run";
        readonly module: string;
        make(inspect: KeepPrograms["inspect"]): SignInPort;
      };
  readonly studio: Adapter<StudioPort>;
  readonly imageStudio: Adapter<ImageStudioPort>;
  readonly recordedImageStudios: readonly RecordedImageStudio[];
  readonly infographicStudio: InfographicStudioAdapter;
  readonly namedInfographicStudios: Readonly<
    Record<NamedInfographicStudio, InfographicStudioAdapter>
  >;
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
