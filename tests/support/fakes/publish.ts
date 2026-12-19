import type { EpisodeGuid, FeedName } from "../../../src/episode/rules.ts";
import type {
  CredentialGrant,
  PublishPort,
} from "../../../src/shared/ports.ts";
import type { EpisodeRelease, ReleasedEpisode } from "./ports.ts";
import { FakeGrant } from "./credentials.ts";

export class FakePublish implements PublishPort {
  readonly credential = "publish-origin";
  readonly releases: EpisodeRelease[] = [];
  private readonly feeds: ReadonlySet<string>;
  private readonly secret: string;
  private readonly released = new Map<string, ReleasedEpisode>();
  constructor(feeds: readonly string[], secret: string) {
    this.feeds = new Set(feeds);
    this.secret = secret;
  }
  hasFeed(feed: FeedName): Promise<boolean> {
    return Promise.resolve(this.feeds.has(feed.text));
  }
  release(
    episode: EpisodeRelease,
    grant: CredentialGrant,
  ): Promise<ReleasedEpisode> {
    if (!(grant instanceof FakeGrant) || !grant.opens(this.secret))
      return Promise.reject(new Error("The origin refused the Credential."));
    if (!this.feeds.has(episode.feed.text))
      return Promise.reject(new Error("The origin has no such Feed."));
    this.releases.push(episode);
    const released: ReleasedEpisode = {
      feed: episode.feed,
      guid: episode.guid,
      audioAddress: `https://origin.example/${episode.feed.text}/${episode.guid.text.slice("urn:uuid:".length)}.m4a`,
    };
    this.released.set(`${episode.feed.text} ${episode.guid.text}`, released);
    return Promise.resolve(released);
  }
  find(
    feed: FeedName,
    guid: EpisodeGuid,
  ): Promise<ReleasedEpisode | undefined> {
    return Promise.resolve(this.released.get(`${feed.text} ${guid.text}`));
  }
}
