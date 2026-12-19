import type {
  CredentialsPort,
  KeepPort,
  PublishPort,
  SignInPort,
  StudioPort,
} from "../../../src/shared/ports.ts";

export type CredentialLease = Awaited<ReturnType<CredentialsPort["lease"]>>;
export type SignInState = Awaited<ReturnType<SignInPort["check"]>>;
export type StudioCapabilities = StudioPort["capabilities"];
export type EpisodeRelease = Parameters<PublishPort["release"]>[0];
export type ReleasedEpisode = Awaited<ReturnType<PublishPort["release"]>>;
export type KeptBag = Awaited<ReturnType<KeepPort["put"]>>;
