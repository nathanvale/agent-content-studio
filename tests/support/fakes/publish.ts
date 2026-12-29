import type { EpisodeGuid, FeedName } from "../../../src/episode/rules.ts";
import type {
  CredentialGrant,
  PublishPort,
} from "../../../src/shared/ports.ts";
import type { EpisodeAudio, PublishedEpisode } from "./ports.ts";

type Script = {
  readonly leakSecretInAddress?: boolean;
  readonly failWithSecret?: boolean;
  readonly answerAddress?: string;
  readonly listedAddress?: string;
  readonly onHasFeed?: () => void;
  readonly onPublish?: () => void;
};

export class FakePublish implements PublishPort {
  readonly credential = "publish-origin";
  readonly calls: string[] = [];
  readonly published: EpisodeAudio[] = [];
  private readonly feeds: ReadonlySet<string>;
  private readonly secret: string;
  private readonly script: Script;
  private readonly held = new Map<string, PublishedEpisode>();
  constructor(feeds: readonly string[], secret: string, script: Script = {}) {
    this.feeds = new Set(feeds);
    this.secret = secret;
    this.script = script;
  }
  hasFeed(feed: FeedName): Promise<boolean> {
    this.calls.push(`hasFeed ${feed.text}`);
    this.script.onHasFeed?.();
    return Promise.resolve(this.feeds.has(feed.text));
  }
  publish(
    episode: EpisodeAudio,
    grant: CredentialGrant,
  ): Promise<PublishedEpisode> {
    this.calls.push(`publish ${episode.feed.text} ${episode.guid.text}`);
    let delivered = "";
    grant.deliver((secret) => {
      delivered = secret;
    });
    if (delivered !== this.secret)
      return Promise.reject(new Error("The origin refused the Credential."));
    if (!this.feeds.has(episode.feed.text))
      return Promise.reject(new Error("The origin has no such Feed."));
    if (this.script.failWithSecret)
      return Promise.reject(
        new Error(`The origin refused the upload signed with ${delivered}.`),
      );
    this.published.push(episode);
    this.script.onPublish?.();
    const leak = this.script.leakSecretInAddress ? `${delivered}/` : "";
    const done: PublishedEpisode = {
      feed: episode.feed,
      guid: episode.guid,
      audioAddress:
        this.script.answerAddress ??
        `https://origin.example/${leak}${episode.feed.text}/${episode.guid.text.slice("urn:uuid:".length)}.m4a`,
    };
    this.held.set(`${episode.feed.text} ${episode.guid.text}`, done);
    return Promise.resolve(done);
  }
  find(
    feed: FeedName,
    guid: EpisodeGuid,
  ): Promise<PublishedEpisode | undefined> {
    this.calls.push(`find ${feed.text} ${guid.text}`);
    const held = this.held.get(`${feed.text} ${guid.text}`);
    const listedAddress = this.script.listedAddress;
    return Promise.resolve(
      held === undefined || listedAddress === undefined
        ? held
        : { ...held, audioAddress: listedAddress },
    );
  }
}
