import { changing, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import type { stateAddon } from "agent-cli-kernel/addons/state";
import type { ArtifactKey } from "../artifact/rules.ts";
import { sha256Of } from "../keep/rules.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import {
  EpisodeGuid,
  decideAudioAddress,
  decideGuid,
} from "../episode/rules.ts";
import type { FeedName } from "../episode/rules.ts";
import type {
  CredentialGrant,
  CredentialsPort,
  PublishPort,
} from "../shared/ports.ts";
import { artifactKeyArgument } from "./artifact-plan.ts";
import { feedFlag, findPublishable } from "./episode-checks.ts";
import { adapterFor, coordinationCause } from "./preflight.ts";
import type { CauseRefused } from "./preflight.ts";
import {
  adapterStation,
  artifactUnknownStation,
  coordinationStations,
  credentialMissingStation,
  feedUnknownStation,
  notFinalStation,
  partialStation,
  stateUnreadableStation,
  successStation,
  withdrawnStation,
} from "./stations.ts";
import type { Wiring } from "./wiring.ts";

const identity = "agent-content-studio.episode-publish";
const publishRerun = "episode publish <artifact> --feed <name>";

type PublishRecorder = {
  record<T>(
    effect: "episode.guid" | "feed.publish",
    operation: () => Promise<T>,
    readBack: (result: T) => Promise<boolean>,
  ): Promise<T>;
};

type EpisodePlan = {
  readonly catalogue: Catalogue;
  readonly publish: PublishPort;
  readonly credentials: CredentialsPort;
  readonly feed: FeedName;
  readonly key: ArtifactKey;
  readonly title: string;
  readonly audio: Uint8Array;
  readonly mint: () => string;
};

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

async function guidOnce(
  plan: EpisodePlan,
  stored: EpisodeGuid | null,
): Promise<EpisodeGuid> {
  const { catalogue, feed, key } = plan;
  const decision = decideGuid(stored);
  if (decision.kind === "keep") return decision.guid;
  const minted = EpisodeGuid.parse(plan.mint());
  if (!minted.ok)
    throw new Error(`The guid minter broke its contract: ${minted.cause}`);
  if ((await catalogue.createGuid(feed, key, minted.value)) === "created")
    return minted.value;
  const adopted = catalogue.guid(feed, key);
  if (adopted.kind !== "found")
    throw new Error(`The guid of ${key.text} in ${feed.text} cannot be read.`);
  return adopted.value;
}

async function publishEpisode(
  transaction: PublishRecorder,
  plan: EpisodePlan,
): Promise<{
  readonly guid?: EpisodeGuid;
  readonly missing?: string;
  readonly unreadable?: string;
  readonly addressRefused?: string;
}> {
  const { catalogue, publish, feed, key } = plan;
  const stored = catalogue.guid(feed, key);
  if (stored.kind === "unreadable") return { unreadable: stored.reason };
  const guid = await transaction.record(
    "episode.guid",
    () => guidOnce(plan, stored.kind === "found" ? stored.value : null),
    (kept) => {
      const back = catalogue.guid(feed, key);
      return Promise.resolve(
        back.kind === "found" && back.value.text === kept.text,
      );
    },
  );
  const granted = await grantFor(plan.credentials, publish);
  if (!granted.ok) return { guid, missing: granted.message };
  let addressRefused: string | undefined;
  await transaction.record(
    "feed.publish",
    async () => {
      const published =
        (await publish.find(feed, guid)) ??
        (await publish.publish(
          { feed, guid, title: plan.title, audio: plan.audio },
          granted.grant,
        ));
      const address = decideAudioAddress(published.audioAddress);
      if (!address.ok) {
        addressRefused = `${address.cause}. ${address.repair}`;
        return;
      }
      await catalogue.writeEpisode({
        feed,
        artifactKey: key,
        guid,
        stage: "published",
        audioAddress: address.value,
      });
    },
    async () => {
      const listed = await publish.find(feed, guid);
      const back = catalogue.episode(feed, key);
      const address =
        listed === undefined
          ? undefined
          : decideAudioAddress(listed.audioAddress);
      return (
        address?.ok === true &&
        back.kind === "found" &&
        back.value.guid.text === guid.text &&
        back.value.audioAddress === address.value
      );
    },
  );
  return addressRefused === undefined ? { guid } : { guid, addressRefused };
}

type Publishable = Extract<
  ReturnType<typeof findPublishable>,
  { readonly ok: true }
>;

async function readyToPublish(
  wiring: Wiring,
  catalogue: Catalogue,
  { artifact, feed }: Publishable,
): Promise<
  | {
      readonly ok: true;
      readonly publish: PublishPort;
      readonly credentials: CredentialsPort;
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
  const audio = catalogue.readBytes(catalogue.audioPath(artifact.key, "final"));
  if (audio.kind === "unreadable")
    return {
      ok: false,
      causeCode: "DOMAIN_STATE_UNREADABLE",
      message: `The final audio of ${artifact.key.text} is unreadable: ${audio.reason}`,
    };
  if (audio.kind !== "read" || sha256Of(audio.bytes) !== artifact.audioSha256)
    return {
      ok: false,
      causeCode: "DOMAIN_STATE_UNREADABLE",
      message: `The final audio of ${artifact.key.text} cannot be read from user state, or its SHA-256 differs from the one recorded with the final Artifact. Restore the audio, or promote a new Preview.`,
    };
  const granted = await grantFor(credentials.port, publish.port);
  if (!granted.ok) return granted;
  return {
    ok: true,
    publish: publish.port,
    credentials: credentials.port,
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
      "Publish a final Artifact to a named Feed as an Episode whose guid is minted once per Episode. There is no default Feed.",
    input: {
      ...emptyInput,
      arguments: [artifactKeyArgument],
      options: [feedFlag],
    },
    capabilities: {},
    effectClass: "external",
    effects: ["episode.guid", "feed.publish"],
    ifNoResult: state.descriptor.ifNoResult,
    heldLockCause: "DOMAIN_CHANGE_HELD",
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
      partialStation(identity, publishRerun),
      ...coordinationStations(identity, publishRerun),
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
          | "DOMAIN_CHANGE_HELD"
          | "DOMAIN_RUN_UNRESOLVED"
          | "DOMAIN_STATE_UNAVAILABLE",
        message: string,
      ) =>
        context.result(
          { commandIdentity: identity, causeCode },
          { message, data: null, effects: unchangedEffects },
        );
      const checked = findPublishable(
        catalogue,
        input.artifact,
        input["--feed"],
      );
      if (!checked.ok) return refuse(checked.causeCode, checked.message);
      const { artifact, feed } = checked;
      const ready = await readyToPublish(wiring, catalogue, checked);
      if (!ready.ok) return refuse(ready.causeCode, ready.message);
      const episodeKey = `${feed.text}/${artifact.key.text}`;
      let done: Awaited<ReturnType<typeof publishEpisode>> = {};
      const outcome = await state.transaction(
        context.state,
        {
          command: identity,
          scope: { resources: [{ resource: "episode", key: episodeKey }] },
          facts: { feed: feed.text, artifact: artifact.key.text },
          supersedeUnresolved: true,
        },
        async (transaction) => {
          done = await publishEpisode(transaction, {
            catalogue,
            publish: ready.publish,
            credentials: ready.credentials,
            feed,
            key: artifact.key,
            title:
              artifact.provenance.sourceName.replace(/\.[^.]*$/, "") ||
              artifact.key.text,
            audio: ready.audio,
            mint: () => wiring.mint.episodeGuid(),
          });
        },
      );
      if (outcome.kind !== "ran")
        return refuse(
          coordinationCause(outcome.kind),
          `Nothing was published for ${episodeKey}: ${outcome.kind}.`,
        );
      const proof = outcome.proof;
      const facts = { idempotencyKey: episodeKey };
      if (proof.transactionState === "unchanged")
        return done.unreadable === undefined
          ? refuse(
              "DOMAIN_STATE_UNAVAILABLE",
              `Nothing was published for ${episodeKey}.`,
            )
          : refuse(
              "DOMAIN_STATE_UNREADABLE",
              `${done.unreadable}. The guid record of ${episodeKey} cannot be read, so nothing was published.`,
            );
      if (proof.transactionState === "partially-completed")
        return context.result(
          { commandIdentity: identity, causeCode: "DOMAIN_CHANGE_PARTIAL" },
          {
            message: `The guid of ${episodeKey} is recorded and the Episode is not published: ${done.missing ?? "the publish step never started"}. Run the same command again; it keeps the same guid.`,
            data: null,
            transaction: proof,
            ...facts,
          },
        );
      if (proof.transactionState === "unknown" || done.guid === undefined)
        return context.result(
          { commandIdentity: identity, causeCode: "DOMAIN_CHANGE_UNCONFIRMED" },
          {
            message: `Publishing ${episodeKey} is not confirmed: ${done.addressRefused ?? "a step did not confirm"}. Run episode publish ${artifact.key.text} --feed ${feed.text} again; it keeps the same guid.`,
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
          message: `Episode ${done.guid.text} is published in Feed ${feed.text}.`,
          data: {
            artifact: artifact.key.text,
            feed: feed.text,
            guid: done.guid.text,
            guidIsPermaLink: false,
          },
          transaction: proof,
          ...facts,
        },
      );
    },
  });
}
