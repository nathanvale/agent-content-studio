import type { Parsed, Refused } from "../pack/rules.ts";

function refuse(cause: string, repair: string): Refused {
  return { ok: false, cause, repair };
}

export class FeedName {
  private readonly brand = "feed";
  readonly text: string;
  private constructor(text: string) {
    this.text = text;
  }
  static parse(raw: string): Parsed<FeedName> {
    return /^[a-z][a-z0-9-]{0,31}$/.test(raw)
      ? { ok: true, value: new FeedName(raw) }
      : refuse(
          `The Feed name ${JSON.stringify(raw)} is not 1 to 32 lower-case letters, digits or dashes`,
          "Pass --feed with the name of a Feed the Publish Port knows, such as test.",
        );
  }
}

export class EpisodeGuid {
  private readonly brand = "episode-guid";
  readonly text: string;
  private constructor(text: string) {
    this.text = text;
  }
  static parse(raw: string): Parsed<EpisodeGuid> {
    return /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
      raw,
    )
      ? { ok: true, value: new EpisodeGuid(raw) }
      : refuse(
          `The Episode guid ${JSON.stringify(raw)} is not a UUIDv7 urn:uuid`,
          "Run state report and check the Episode catalogue in user state by hand.",
        );
  }
}

export type EpisodeStage = "published" | "withdrawn";

type StoredGuid =
  | { readonly kind: "found"; readonly value: EpisodeGuid }
  | { readonly kind: "missing" }
  | { readonly kind: "unreadable"; readonly reason: string };

type GuidDecision =
  | {
      readonly kind: "keep";
      readonly guid: EpisodeGuid;
      readonly from: "guid-record" | "episode-record";
    }
  | { readonly kind: "mint" }
  | { readonly kind: "unreadable"; readonly reason: string }
  | {
      readonly kind: "conflict";
      readonly guidRecord: EpisodeGuid;
      readonly episodeRecord: EpisodeGuid;
      readonly cause: string;
      readonly repair: string;
    };

export function decideGuid(
  guidRecord: StoredGuid,
  episodeGuid: EpisodeGuid | null,
): GuidDecision {
  switch (guidRecord.kind) {
    case "unreadable":
      return { kind: "unreadable", reason: guidRecord.reason };
    case "found":
      if (episodeGuid === null || guidRecord.value.text === episodeGuid.text)
        return { kind: "keep", guid: guidRecord.value, from: "guid-record" };
      return {
        kind: "conflict",
        guidRecord: guidRecord.value,
        episodeRecord: episodeGuid,
        ...refuse(
          `The guid record holds ${guidRecord.value.text} and the Episode record holds ${episodeGuid.text}; publish never chooses between them`,
          "Run state report, check which guid is in the Feed, and repair the wrong record in user state by hand.",
        ),
      };
    case "missing":
      return episodeGuid === null
        ? { kind: "mint" }
        : { kind: "keep", guid: episodeGuid, from: "episode-record" };
    default: {
      const unhandled: never = guidRecord;
      return unhandled;
    }
  }
}

export function decideEpisodePublish(
  stage: EpisodeStage | null,
): Parsed<"published"> {
  switch (stage) {
    case null:
    case "published":
      return { ok: true, value: "published" };
    case "withdrawn":
      return refuse(
        "The Episode was withdrawn from this Feed, and publish never brings a withdrawn Episode back",
        "Publish the Artifact to another Feed, or make a new Artifact.",
      );
    default: {
      const unhandled: never = stage;
      return unhandled;
    }
  }
}

export function decideAudioAddress(raw: string): Parsed<string> {
  const repair =
    "Fix the Publish Adapter so it answers with a plain https address, then run episode publish again; it keeps the same guid.";
  if (!URL.canParse(raw))
    return refuse(
      "The Publish Port answered with an audio address that is not a URL",
      repair,
    );
  const address = new URL(raw);
  if (address.protocol !== "https:")
    return refuse(
      "The Publish Port answered with an audio address that is not https",
      repair,
    );
  if (
    address.search !== "" ||
    address.username !== "" ||
    address.password !== ""
  )
    return refuse(
      "The Publish Port answered with an audio address that carries a query string or user info, which could hold a secret",
      repair,
    );
  return { ok: true, value: address.href };
}
