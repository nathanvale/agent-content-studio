import {
  command,
  emptyInput,
  station,
  stationDefaults,
  unchangedEffects,
} from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import type { stateAddon } from "agent-cli-kernel/addons/state";
import { loadedState } from "../shared/loaded-state.ts";
import { decideGuid } from "../episode/rules.ts";
import type { Catalogue, Loaded } from "../catalogue/catalogue.ts";
import { causes } from "./causes.ts";
import { findPublishable } from "./episode-checks.ts";
import {
  infographicRows,
  infographicWaitingText,
} from "./infographic-waiting.ts";
import { reportIdentity, stateUnreadableStation } from "./stations.ts";

function foundOnly<T, R>(
  loaded: readonly Loaded<T>[],
  shape: (value: T) => R,
): { readonly found: R[]; readonly unreadable: string[] } {
  const found: R[] = [];
  const unreadable: string[] = [];
  for (const item of loaded) {
    if (item.kind === "found") found.push(shape(item.value));
    if (item.kind === "unreadable") unreadable.push(item.reason);
  }
  return { found, unreadable };
}

type ListedCatalogue = Extract<
  Awaited<ReturnType<Catalogue["list"]>>,
  { readonly kind: "listed" }
>;

type ListedEpisode = Extract<
  ListedCatalogue["episodes"][number],
  { readonly kind: "found" }
>["value"];

function restoreAdvice(catalogue: Catalogue, episode: ListedEpisode): string {
  if (episode.stage === "withdrawn")
    return "nothing needs doing because a withdrawn Episode is never published again.";
  const { feed, artifactKey } = episode;
  const command = `run episode publish ${artifactKey.text} --feed ${feed.text} again to restore it`;
  const checked = findPublishable(catalogue, artifactKey.text, feed.text);
  return checked.ok
    ? `${command}.`
    : `publish refuses for now: ${checked.message} After that, ${command}.`;
}

function guidFaults(catalogue: Catalogue, listed: ListedCatalogue): string[] {
  const issues: string[] = [];
  const heldByEpisode = new Set<string>();
  for (const item of listed.episodes) {
    if (item.kind !== "found") continue;
    const episode = item.value;
    const { feed, artifactKey, guid } = episode;
    const decision = decideGuid(catalogue.guid(feed, artifactKey), guid);
    const recordPath = `episodes/${feed.text}/${artifactKey.text}.guid.json`;
    if (decision.kind === "keep" && decision.from === "episode-record")
      issues.push(
        `${recordPath} is missing for Episode ${guid.text}; ${restoreAdvice(catalogue, episode)}`,
      );
    if (decision.kind === "conflict")
      issues.push(
        `${recordPath} disagrees with episodes/${feed.text}/${artifactKey.text}.json: ${decision.cause}. ${decision.repair}`,
      );
    if (decision.kind === "unreadable") {
      heldByEpisode.add(decision.reason);
      issues.push(
        `${decision.reason}. The Episode record holds guid ${guid.text}, so this guid record can be removed by hand; then run state report again for the next step.`,
      );
    }
  }
  for (const item of listed.guids)
    if (item.kind === "unreadable" && !heldByEpisode.has(item.reason))
      issues.push(
        `${item.reason}. The Feed may already hold this Episode and no Episode record holds its guid, so do not remove this record: check the Feed, and write back the guid the Feed shows by hand. Remove the record only when the Feed does not hold the Episode.`,
      );
  return issues;
}

export function stateReport(
  state: ReturnType<typeof stateAddon>,
  catalogue: Catalogue,
) {
  return command({
    identity: reportIdentity,
    route: ["state", "report"],
    summary:
      "Report unfinished changes, recorded Studio Jobs, Artifacts and Episodes. Changes nothing.",
    input: emptyInput,
    capabilities: {},
    stations: [
      station(causes, {
        ...stationDefaults,
        commandIdentity: reportIdentity,
        causeCode: "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
        trigger: "The state and the catalogue were read.",
        repairAction: null,
        guidance: {
          next: {
            kind: "instruction",
            text: "Run the command of each unfinished change again with the same Run, Artifact or Feed to resume it.",
          },
        },
        independentObservable: `${reportIdentity}:read`,
      }),
      stateUnreadableStation(reportIdentity),
    ],
    run: async (_input, context) => {
      const report = state.report();
      if (!report.ok && report.reason !== "missing")
        return context.result(
          {
            commandIdentity: reportIdentity,
            causeCode: "DOMAIN_STATE_UNREADABLE",
          },
          {
            message: `The state journal is ${report.reason}.`,
            data: null,
            effects: unchangedEffects,
          },
        );
      const unfinished = await Promise.all(
        (report.ok ? report.unfinished : []).map(async (entry) => {
          const history = loadedState(await state.history(entry.operationId));
          return {
            operationId: entry.operationId,
            command: entry.commandIdentity,
            effects: [...entry.effects],
            facts: history.facts,
            unreadable: history.unreadable,
          };
        }),
      );
      const listed = await catalogue.list();
      if (listed.kind === "unlisted")
        return context.result(
          {
            commandIdentity: reportIdentity,
            causeCode: "DOMAIN_STATE_UNREADABLE",
          },
          {
            message: `The catalogue folder ${listed.folder} under the state folder cannot be listed (${listed.code}).`,
            data: null,
            effects: unchangedEffects,
          },
        );
      const jobs = foundOnly(listed.jobs, (job) => ({
        requestKey: job.requestKey,
        job: job.jobKey?.text ?? null,
        studio: job.studio,
      }));
      const artifacts = foundOnly(listed.artifacts, (artifact) => ({
        artifact: artifact.key.text,
        stage: artifact.stage,
        kept: artifact.kept?.name ?? null,
      }));
      const episodes = foundOnly(listed.episodes, (episode) => ({
        artifact: episode.artifactKey.text,
        feed: episode.feed.text,
        guid: episode.guid.text,
        stage: episode.stage,
        audioAddress: episode.audioAddress,
      }));
      const infographics = infographicRows(
        catalogue,
        listed.artifacts.flatMap((item) =>
          item.kind === "found" ? [item.value] : [],
        ),
      );
      const guidIssues = guidFaults(catalogue, listed);
      return context.result(
        {
          commandIdentity: reportIdentity,
          causeCode: "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
        },
        {
          message: `${String(unfinished.length)} unfinished changes, ${String(artifacts.found.length)} Artifacts, ${String(episodes.found.length)} Episodes.${infographicWaitingText(infographics)}`,
          data: {
            unfinished,
            jobs: jobs.found,
            artifacts: artifacts.found,
            episodes: episodes.found,
            infographics,
            unreadable: [
              ...jobs.unreadable,
              ...artifacts.unreadable,
              ...episodes.unreadable,
              ...guidIssues,
            ],
          },
          effects: unchangedEffects,
        },
      );
    },
  });
}
