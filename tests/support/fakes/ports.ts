import type {
  CredentialsPort,
  KeepPort,
  PublishPort,
  StudioPort,
} from "../../../src/shared/ports.ts";

export type CredentialLease = Awaited<ReturnType<CredentialsPort["lease"]>>;
export type StudioCapabilities = StudioPort["capabilities"];
export type EpisodeAudio = Parameters<PublishPort["publish"]>[0];
export type PublishedEpisode = Awaited<ReturnType<PublishPort["publish"]>>;
export type KeptCopy = Awaited<ReturnType<KeepPort["put"]>>;
