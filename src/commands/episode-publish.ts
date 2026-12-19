import { changing, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import type { stateAddon } from "agent-cli-kernel/addons/state";
import { EpisodeGuid, decideGuid } from "../episode/rules.ts";
import type { FeedName } from "../episode/rules.ts";
import type {
  CredentialGrant,
  CredentialsPort,
  PublishPort,
} from "../shared/ports.ts";
import type { Catalogue, EpisodeRecord } from "./catalogue.ts";
import { feedFlag, findPublishable } from "./episode-checks.ts";
import { artifactKeyArgument } from "./artifact-plan.ts";
import { adapterFor, coordinationCause } from "./preflight.ts";
import type { CauseRefused } from "./preflight.ts";
import {
  artifactUnknownStation,
  coordinationStations,
  credentialMissingStation,
  feedUnknownStation,
  adapterStation,
  notFinalStation,
  partialStation,
  stateUnreadableStation,
  successStation,
  withdrawnStation,
} from "./stations.ts";
import type { Wiring } from "./wiring.ts";

const identity = "agent-content-studio.episode-publish";

type ReleaseRecorder = {
  record<T>(
    effect: "episode.guid" | "feed.release",
    operation: () => Promise<T>,
    readBack: (result: T) => Promise<boolean>,
  ): Promise<T>;
};

async function release(
  transaction: ReleaseRecorder,
  found: {
    readonly catalogue: Catalogue;
    readonly publish: PublishPort;
    readonly grant: CredentialGrant;
    readonly episode: Omit<EpisodeRecord, "audioAddress" | "stage">;
    readonly title: string;
    readonly audio: Uint8Array;
  },
): Promise<void> {
  const { catalogue, publish, episode } = found;
  let minted = false;
  await transaction.record(
    "episode.guid",
    () => catalogue.writeGuid(episode.feed, episode.artifactId, episode.guid),
    () => {
      const back = catalogue.guid(episode.feed, episode.artifactId);
      minted = back.kind === "found" && back.value.text === episode.guid.text;
      return Promise.resolve(minted);
    },
  );
  if (!minted) return;
  await transaction.record(
    "feed.release",
    async () => {
      const released = await publish.release(
        {
          feed: episode.feed,
          guid: episode.guid,
          title: found.title,
          audio: found.audio,
        },
        found.grant,
      );
      await catalogue.writeEpisode({
        ...episode,
        stage: "published",
        audioAddress: released.audioAddress,
      });
    },
    async () => {
      const listed = await publish.find(episode.feed, episode.guid);
      const back = catalogue.episode(episode.feed, episode.artifactId);
      return (
        listed !== undefined &&
        back.kind === "found" &&
        back.value.guid.text === episode.guid.text
      );
    },
  );
}

function guidFor(
  catalogue: Catalogue,
  feed: FeedName,
  found: Parameters<Catalogue["guid"]>[1],
  mint: () => string,
): EpisodeGuid | { readonly reason: string } {
  const stored = catalogue.guid(feed, found);
  if (stored.kind === "unreadable") return { reason: stored.reason };
  const decision = decideGuid(stored.kind === "found" ? stored.value : null);
  if (decision.kind === "keep") return decision.guid;
  const minted = EpisodeGuid.parse(mint());
  if (!minted.ok)
    throw new Error(`The guid minter broke its contract: ${minted.cause}`);
  return minted.value;
}

async function grantFor(
  credentials: CredentialsPort,
  publish: PublishPort,
): Promise<
  | { readonly ok: true; readonly grant: CredentialGrant }
  | CauseRefused<"DOMAIN_CREDENTIAL_MISSING">
> {
  const lease = await credentials.lease(publish.credential);
  if (lease.kind === "missing")
    return {
      ok: false,
      causeCode: "DOMAIN_CREDENTIAL_MISSING",
      message: `The Credentials Port holds no Credential named ${lease.credential}.`,
    };
  return { ok: true, grant: lease.grant };
}

type Publishable = Extract<
  ReturnType<typeof findPublishable>,
  { readonly ok: true }
>;

async function releaseInputs(
  wiring: Wiring,
  catalogue: Catalogue,
  { artifact, feed }: Publishable,
): Promise<
  | {
      readonly ok: true;
      readonly publish: PublishPort;
      readonly grant: CredentialGrant;
      readonly guid: EpisodeGuid;
      readonly audio: Uint8Array;
    }
  | CauseRefused<
      | "DOMAIN_ADAPTER_MISSING"
      | "DOMAIN_FEED_UNKNOWN"
      | "DOMAIN_STATE_UNREADABLE"
      | "DOMAIN_CREDENTIAL_MISSING"
    >
> {
  const publish = adapterFor(wiring.ports.publish, "Publish");
  if (!publish.ok) return publish;
  const credentials = adapterFor(wiring.ports.credentials, "Credentials");
  if (!credentials.ok) return credentials;
  if (!(await publish.port.hasFeed(feed)))
    return {
      ok: false,
      causeCode: "DOMAIN_FEED_UNKNOWN",
      message: `The Publish Port knows no Feed named ${feed.text}.`,
    };
  const guid = guidFor(catalogue, feed, artifact.id, () =>
    wiring.mint.episodeGuid(),
  );
  if (!(guid instanceof EpisodeGuid))
    return {
      ok: false,
      causeCode: "DOMAIN_STATE_UNREADABLE",
      message: guid.reason,
    };
  const audio = catalogue.readBytes(catalogue.audioPath(artifact.id, "final"));
  if (audio.kind !== "read")
    return {
      ok: false,
      causeCode: "DOMAIN_STATE_UNREADABLE",
      message: `The final audio of ${artifact.id.text} cannot be read from user state.`,
    };
  const grant = await grantFor(credentials.port, publish.port);
  if (!grant.ok) return grant;
  return {
    ok: true,
    publish: publish.port,
    grant: grant.grant,
    guid,
    audio: audio.bytes,
  };
}

export function episodePublish(
  state: ReturnType<typeof stateAddon>,
  wiring: Wiring,
  catalogue: Catalogue,
) {
  return changing({
    identity,
    route: ["episode", "publish"],
    summary:
      "Publish a final Artifact to a named Feed as an Episode whose guid is minted once per Episode per Feed. There is no default Feed.",
    input: {
      ...emptyInput,
      arguments: [artifactKeyArgument],
      options: [feedFlag],
    },
    capabilities: {},
    effectClass: "external",
    effects: ["episode.guid", "feed.release"],
    ifNoResult: state.descriptor.ifNoResult,
    heldLockCause: "DOMAIN_RUN_HELD",
    unresolvedCaseCause: "DOMAIN_RUN_UNRESOLVED",
    stations: [
      successStation(identity, "The Episode is in the Feed and the catalogue."),
      artifactUnknownStation(identity),
      notFinalStation(identity),
      feedUnknownStation(identity),
      withdrawnStation(identity),
      stateUnreadableStation(identity),
      adapterStation(identity),
      credentialMissingStation(identity),
      {
        ...partialStation(identity),
        reachability: "declared-unreachable",
        unreachableRationale:
          "The release starts only after the guid is confirmed, so a confirmed guid with an unstarted release cannot end a run.",
      },
      ...coordinationStations(identity),
    ],
    run: async (input, context) => {
      const refuse = (
        causeCode:
          | "DOMAIN_ARTIFACT_UNKNOWN"
          | "DOMAIN_ARTIFACT_NOT_FINAL"
          | "DOMAIN_FEED_UNKNOWN"
          | "DOMAIN_EPISODE_WITHDRAWN"
          | "DOMAIN_STATE_UNREADABLE"
          | "DOMAIN_ADAPTER_MISSING"
          | "DOMAIN_CREDENTIAL_MISSING"
          | "DOMAIN_RUN_HELD"
          | "DOMAIN_RUN_UNRESOLVED"
          | "DOMAIN_STATE_UNAVAILABLE",
        message: string,
      ) =>
        context.result(
          { commandIdentity: identity, causeCode },
          { message, data: null, effects: unchangedEffects },
        );
      const checked = findPublishable(catalogue, input.id, input["--feed"]);
      if (!checked.ok) return refuse(checked.causeCode, checked.message);
      const { artifact, feed } = checked;
      const ready = await releaseInputs(wiring, catalogue, checked);
      if (!ready.ok) return refuse(ready.causeCode, ready.message);
      const { guid } = ready;
      const episodeKey = `${feed.text}/${artifact.id.text}`;
      const outcome = await state.transaction(
        context.state,
        {
          command: identity,
          scope: { resources: [{ resource: "episode", key: episodeKey }] },
          facts: { feed: feed.text, artifact: artifact.id.text },
          supersedeUnresolved: true,
        },
        (transaction) =>
          release(transaction, {
            catalogue,
            publish: ready.publish,
            grant: ready.grant,
            episode: { feed, artifactId: artifact.id, guid },
            title: artifact.provenance.sourceName.replace(/\.[^.]*$/, ""),
            audio: ready.audio,
          }),
      );
      if (outcome.kind !== "ran")
        return refuse(
          coordinationCause(outcome.kind),
          `Nothing was published for ${episodeKey}: ${outcome.kind}.`,
        );
      const proof = outcome.proof;
      const facts = { idempotencyKey: episodeKey };
      if (proof.transactionState === "unchanged")
        return refuse(
          "DOMAIN_STATE_UNAVAILABLE",
          `Nothing was published for ${episodeKey}.`,
        );
      if (proof.transactionState === "partially-completed")
        return context.result(
          { commandIdentity: identity, causeCode: "DOMAIN_CHANGE_PARTIAL" },
          {
            message: `Publishing ${episodeKey} stopped before the release.`,
            data: null,
            transaction: proof,
            ...facts,
          },
        );
      if (proof.transactionState === "unknown")
        return context.result(
          { commandIdentity: identity, causeCode: "DOMAIN_CHANGE_UNCONFIRMED" },
          {
            message: `Publishing ${episodeKey} is not confirmed; run episode publish ${artifact.id.text} --feed ${feed.text} again; it keeps the same guid.`,
            data: null,
            transaction: proof,
            ...facts,
          },
        );
      return context.result(
        {
          commandIdentity: identity,
          causeCode: "SUCCESS_COMPLETED" satisfies keyof typeof commonCauses,
        },
        {
          message: `Episode ${guid.text} is published in Feed ${feed.text}.`,
          data: {
            artifact: artifact.id.text,
            feed: feed.text,
            guid: guid.text,
            guidIsPermaLink: false,
          },
          transaction: proof,
          ...facts,
        },
      );
    },
  });
}
