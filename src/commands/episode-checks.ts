import { artifactKinds } from "../artifact/rules.ts";
import { FeedName, decideEpisodePublish } from "../episode/rules.ts";
import { artifactIn } from "../catalogue/catalogue.ts";
import type { AudioOverviewRecord } from "../catalogue/artifact-record.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import type { CauseRefused } from "./preflight.ts";

export const feedFlag = {
  name: "--feed",
  aliases: [],
  summary:
    "The Feed to publish to, such as test. Required: there is no default Feed.",
  required: true,
  repeatable: false,
  value: {
    kind: "string",
    minLength: 1,
    maxLength: 32,
    choices: null,
    pattern: null,
  },
} as const;

type Publishable =
  | {
      readonly ok: true;
      readonly artifact: AudioOverviewRecord;
      readonly feed: FeedName;
    }
  | CauseRefused<
      | "DOMAIN_ARTIFACT_UNKNOWN"
      | "DOMAIN_ARTIFACT_NOT_FINAL"
      | "DOMAIN_ARTIFACT_NOT_AUDIO"
      | "DOMAIN_FEED_UNKNOWN"
      | "DOMAIN_EPISODE_WITHDRAWN"
      | "DOMAIN_STATE_UNREADABLE"
    >;

export function findPublishable(
  catalogue: Catalogue,
  rawId: string,
  rawFeed: string,
): Publishable {
  const feed = FeedName.parse(rawFeed);
  if (!feed.ok)
    return {
      ok: false,
      causeCode: "DOMAIN_FEED_UNKNOWN",
      message: `${feed.cause}. ${feed.repair}`,
    };
  const found = artifactIn(catalogue, rawId);
  if (!found.ok) return found;
  const artifact = found.artifact;
  if (artifact.kind !== "audio-overview") {
    const refused = artifactKinds[artifact.kind].decidePublish();
    return {
      ok: false,
      causeCode: "DOMAIN_ARTIFACT_NOT_AUDIO",
      message: `${refused.cause}. ${refused.repair}`,
    };
  }
  const decided = artifactKinds[artifact.kind].decidePublish(artifact.stage);
  if (!decided.ok)
    return {
      ok: false,
      causeCode: "DOMAIN_ARTIFACT_NOT_FINAL",
      message: `${decided.cause}. ${decided.repair}`,
    };
  const episode = catalogue.episode(feed.value, artifact.key);
  if (episode.kind === "unreadable")
    return {
      ok: false,
      causeCode: "DOMAIN_STATE_UNREADABLE",
      message: episode.reason,
    };
  const episodeDecided = decideEpisodePublish(
    episode.kind === "found" ? episode.value.stage : null,
  );
  if (!episodeDecided.ok)
    return {
      ok: false,
      causeCode: "DOMAIN_EPISODE_WITHDRAWN",
      message: `${episodeDecided.cause}. ${episodeDecided.repair}`,
    };
  return {
    ok: true,
    artifact,
    feed: feed.value,
  };
}
