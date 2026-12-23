import { command, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import type { Catalogue } from "../catalogue/catalogue.ts";
import { artifactKeyArgument } from "./artifact-plan.ts";
import { notAudioStation } from "./concept-stations.ts";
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
      const guid = catalogue.guid(checked.feed, checked.artifact.key);
      if (guid.kind === "unreadable")
        return context.result(
          {
            commandIdentity: identity,
            causeCode: "DOMAIN_STATE_UNREADABLE",
          },
          {
            message: `${guid.reason}. The guid record of ${checked.artifact.key.text} in Feed ${checked.feed.text} cannot be read, so no Plan can say which guid publish keeps.`,
            data: null,
            effects: unchangedEffects,
          },
        );
      return context.result(
        {
          commandIdentity: identity,
          causeCode: "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
        },
        {
          message: `Plan: publish ${checked.artifact.key.text} to Feed ${checked.feed.text}.`,
          data: {
            artifact: checked.artifact.key.text,
            feed: checked.feed.text,
            settings: checked.artifact.provenance.settings,
            guid:
              guid.kind === "found"
                ? { kind: "kept", guid: guid.value.text }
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
