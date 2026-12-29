import { command, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import type { Catalogue } from "../catalogue/catalogue.ts";
import { artifactKeyArgument } from "./artifact-plan.ts";
import { notAudioStation } from "./meme-stations.ts";
import { feedFlag, findPublishable } from "./episode-checks.ts";
import {
  artifactUnknownStation,
  feedUnknownStation,
  unchangedStation,
  notFinalStation,
  stateUnreadableStation,
  withdrawnStation,
} from "./stations.ts";

const identity = "agent-content-studio.episode-publish-plan";

export function episodePublishPlan(catalogue: Catalogue) {
  return command({
    identity,
    route: ["episode", "publish", "plan"],
    summary:
      "Show the Plan for episode publish: the final Artifact's Settings with each source Layer, the Feed, and whether a guid would be minted. Changes nothing.",
    input: {
      ...emptyInput,
      arguments: [artifactKeyArgument],
      options: [feedFlag],
    },
    capabilities: {},
    stations: [
      unchangedStation(identity, "The Plan was resolved."),
      artifactUnknownStation(identity),
      notFinalStation(identity),
      notAudioStation(identity),
      feedUnknownStation(identity),
      withdrawnStation(identity),
      stateUnreadableStation(identity),
    ],
    run: (input, context) => {
      const checked = findPublishable(
        catalogue,
        input.artifact,
        input["--feed"],
      );
      if (!checked.ok)
        return context.result(
          { commandIdentity: identity, causeCode: checked.causeCode },
          { message: checked.message, data: null, effects: unchangedEffects },
        );
      return context.result(
        {
          commandIdentity: identity,
          causeCode: "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
        },
        {
          message: `Plan: publish ${checked.artifact.key.text} to Feed ${checked.feed.text}. Sign-in, the Feed and the Credential are checked only at publish.`,
          data: {
            artifact: checked.artifact.key.text,
            feed: checked.feed.text,
            settings: checked.artifact.provenance.settings,
            guid:
              checked.guid.kind === "keep"
                ? { kind: "kept", guid: checked.guid.guid.text }
                : { kind: "minted at publish" },
            publishCalls: [
              "lease the Publish Credential",
              "publish the Episode",
            ],
          },
          effects: unchangedEffects,
        },
      );
    },
  });
}
