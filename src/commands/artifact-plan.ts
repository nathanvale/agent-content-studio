import { command, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import { artifactKinds, requestKeyFor } from "../artifact/rules.ts";
import { draftProfile } from "../settings/rules.ts";
import { descriptionLimit } from "../infographic/rules.ts";
import type { MemeImageRecord } from "../catalogue/artifact-record.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import { infographicPromotePlan } from "./infographic-promote.ts";
import {
  infographicDescriptionStation,
  infographicFinalStation,
} from "./infographic-stations.ts";
import { memeKeepPlan } from "./meme-final.ts";
import { artifactRemoveRefusal } from "./meme-remove-text.ts";
import { memeImageFinalStation, runRecordStation } from "./meme-stations.ts";
import { previewSource, sourceFlag } from "./make-flags.ts";
import { findPreview, pinnedFolderFor, sourceOf } from "./promote-checks.ts";
import {
  artifactUnknownStation,
  unchangedStation,
  notPreviewStation,
  packStation,
  settingsChangedStation,
  sourceChangedStation,
  sourceStation,
  stateUnreadableStation,
} from "./stations.ts";
import { planRecordedJob } from "./studio-job.ts";
import { lockNotes, lockViews, promoteLocksFor } from "./promote-locks.ts";
import type { Wiring } from "./wiring.ts";

const makeIdentity = "agent-content-studio.artifact-make-plan";
const promoteIdentity = "agent-content-studio.artifact-promote-plan";

export const artifactKeyArgument = {
  name: "artifact",
  summary: "The Artifact key that state report lists.",
  required: true,
  value: {
    kind: "string",
    minLength: 1,
    maxLength: 80,
    choices: null,
    pattern: null,
  },
} as const;

export const descriptionFlag = {
  name: "--description",
  aliases: [],
  summary:
    "The written description of an infographic: what the picture shows, in a few sentences. Needed to approve one, saved beside the picture, and refused on audio and memes.",
  required: false,
  repeatable: false,
  value: {
    kind: "string",
    minLength: 1,
    maxLength: descriptionLimit,
    choices: null,
    pattern: null,
  },
} as const;

export function artifactMakePlan(wiring: Wiring) {
  return command({
    identity: makeIdentity,
    route: ["artifact", "make", "plan"],
    summary:
      "Show the Plan for artifact make: the resolved Settings with each source Layer, and the Studio Job it would spend. Changes nothing.",
    input: { ...emptyInput, options: [sourceFlag] },
    capabilities: {},
    stations: [
      unchangedStation(makeIdentity, "The Plan was resolved."),
      sourceStation(makeIdentity),
      packStation(makeIdentity),
    ],
    run: (input, context) => {
      const refuse = (
        causeCode: "DOMAIN_SOURCE_UNREADABLE" | "DOMAIN_PACK_UNREADABLE",
        message: string,
      ) =>
        context.result(
          { commandIdentity: makeIdentity, causeCode },
          { message, data: null, effects: unchangedEffects },
        );
      const inputs = previewSource(input["--source"], wiring);
      if (!inputs.ok) return refuse(inputs.causeCode, inputs.message);
      const { source, settings } = inputs;
      const { plan } = artifactKinds["audio-overview"];
      return context.result(
        {
          commandIdentity: makeIdentity,
          causeCode: "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
        },
        {
          message: plan.previewText(source.name, draftProfile.name),
          data: {
            source: { name: source.name, sha256: source.sha256 },
            settings,
            studioCalls: plan.studioCalls,
            quota: plan.quota,
          },
          effects: unchangedEffects,
        },
      );
    },
  });
}

const keepSettingNames = ["keep-folder", "keep-account"];

function keepSettingsFor(adapter: Wiring["ports"]["keep"]) {
  switch (adapter.kind) {
    case "per-run":
    case "client":
      return adapter.settings().map((kept, at) =>
        kept.ok
          ? { ...kept.value }
          : {
              name: keepSettingNames[at] ?? "keep",
              layer: "user",
              refused: `${kept.cause}. ${kept.repair}`,
            },
      );
    case "ready":
    case "missing":
      return [];
    default: {
      const unhandled: never = adapter;
      return unhandled;
    }
  }
}

function notRecordedNote(settings: {
  readonly archetypes: readonly { readonly version: number | null }[];
  readonly packs: readonly { readonly sha256: string | null }[];
}): string {
  const hasUnrecorded =
    settings.archetypes.some((entry) => entry.version === null) ||
    settings.packs.some((entry) => entry.sha256 === null);
  return hasUnrecorded
    ? " Some Archetype version or Pack fingerprint details were not recorded when this Preview was saved."
    : "";
}

async function pictureReady(
  wiring: Wiring,
  catalogue: Catalogue,
  preview: MemeImageRecord,
) {
  const removal = await artifactRemoveRefusal(catalogue, preview);
  if (removal !== null) return removal;
  const meme = memeKeepPlan(catalogue, preview);
  if (!meme.ok) return meme;
  const pinned = pinnedFolderFor(catalogue, meme.copy.contentHash);
  if (!pinned.ok) return pinned;
  const found = promoteLocksFor(wiring, preview.provenance.settings);
  return found.ok
    ? ({ ok: true, meme, locks: found.value.locks } as const)
    : found;
}

export function artifactPromotePlan(wiring: Wiring, catalogue: Catalogue) {
  return command({
    identity: promoteIdentity,
    route: ["artifact", "promote", "plan"],
    summary:
      "Show the Plan for artifact promote: the Settings, resolved again without the draft Profile for audio, any Studio Job and the Keep copy. Changes nothing.",
    input: {
      ...emptyInput,
      arguments: [artifactKeyArgument],
      options: [descriptionFlag],
    },
    capabilities: {},
    stations: [
      unchangedStation(promoteIdentity, "The Plan was resolved."),
      artifactUnknownStation(promoteIdentity),
      notPreviewStation(promoteIdentity),
      memeImageFinalStation(promoteIdentity),
      infographicDescriptionStation(promoteIdentity),
      infographicFinalStation(promoteIdentity),
      runRecordStation(promoteIdentity),
      stateUnreadableStation(promoteIdentity),
      packStation(promoteIdentity),
      sourceChangedStation(promoteIdentity),
      settingsChangedStation(promoteIdentity),
    ],
    run: async (input, context) => {
      const checked = findPreview(
        catalogue,
        wiring.packs,
        input.artifact,
        input["--description"],
      );
      if (!checked.ok)
        return context.result(
          { commandIdentity: promoteIdentity, causeCode: checked.causeCode },
          { message: checked.message, data: null, effects: unchangedEffects },
        );
      if (checked.kind === "infographic") {
        const planned = infographicPromotePlan(
          catalogue,
          checked.preview,
          input["--description"],
          keepSettingsFor(wiring.ports.keep),
        );
        return planned.ok
          ? context.result(
              {
                commandIdentity: promoteIdentity,
                causeCode:
                  "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
              },
              planned.facts,
            )
          : context.result(
              {
                commandIdentity: promoteIdentity,
                causeCode: planned.causeCode,
              },
              {
                message: planned.message,
                data: null,
                effects: unchangedEffects,
              },
            );
      }
      const { key, preview, settings } = checked;
      const { plan } = artifactKinds[preview.kind];
      const keepSettings = keepSettingsFor(wiring.ports.keep);
      if (preview.kind === "meme-image") {
        const ready = await pictureReady(wiring, catalogue, preview);
        if (!ready.ok)
          return context.result(
            { commandIdentity: promoteIdentity, causeCode: ready.causeCode },
            { message: ready.message, data: null, effects: unchangedEffects },
          );
        const { meme, locks } = ready;
        const fingerprint = meme.copy.contentHash;
        const legacyNote = notRecordedNote(preview.provenance.settings);
        const privateVersions = lockViews(locks);
        return context.result(
          {
            commandIdentity: promoteIdentity,
            causeCode: "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
          },
          {
            message: `${plan.finalText(key)}${legacyNote}${lockNotes(locks)}`,
            data: {
              artifact: key.text,
              ...(privateVersions.length === 0 ? {} : { privateVersions }),
              image: meme.imagePath,
              caption: meme.concept.caption,
              scene: meme.concept.scene,
              joke: meme.concept.joke,
              why: meme.concept.why,
              references: meme.references,
              provenance: preview.provenance,
              fingerprint,
              yesCommand: [
                "artifact",
                "promote",
                key.text,
                "--yes",
                fingerprint,
              ],
              settings,
              studioCalls: plan.studioCalls,
              keepCalls: plan.keepCalls,
              keepSettings,
              quota: plan.quota,
            },
            effects: unchangedEffects,
          },
        );
      }
      const snapshot = sourceOf(catalogue, preview);
      if (!snapshot.ok)
        return context.result(
          { commandIdentity: promoteIdentity, causeCode: snapshot.causeCode },
          { message: snapshot.message, data: null, effects: unchangedEffects },
        );
      const jobPlan = planRecordedJob(catalogue, {
        requestKey: requestKeyFor(key.text, "final"),
        sourceSha256: snapshot.source.sha256,
        settings,
      });
      if (jobPlan.kind === "refused")
        return context.result(
          { commandIdentity: promoteIdentity, causeCode: jobPlan.causeCode },
          { message: jobPlan.message, data: null, effects: unchangedEffects },
        );
      const legacyNote = notRecordedNote(preview.provenance.settings);
      const audioPlan =
        jobPlan.kind === "resume"
          ? {
              message: `Plan: resume Studio Job ${jobPlan.jobKey.text} to make ${key.text} final, then the Keep Port keeps its copy.${legacyNote}`,
              studioCalls: [`wait for Studio Job ${jobPlan.jobKey.text}`],
              quota: { studioJobs: 0 },
              job: jobPlan.jobKey.text,
            }
          : jobPlan.kind === "uncertain"
            ? {
                message: `Plan: an earlier run stopped while asking the Studio for a Job for ${key.text}, and only the Studio knows if it exists; at most one new Studio Job will be spent, then the Keep Port keeps its copy.${legacyNote}`,
                studioCalls: [
                  "check the Studio for an existing Job, or create one audio Job",
                  "wait for the Job",
                ],
                quota: { studioJobsAtMost: 1 },
              }
            : {
                message: `${plan.finalText(key)}${legacyNote}`,
                studioCalls: plan.studioCalls,
                quota: plan.quota,
              };
      return context.result(
        {
          commandIdentity: promoteIdentity,
          causeCode: "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
        },
        {
          message: audioPlan.message,
          data: {
            artifact: key.text,
            settings,
            ...("job" in audioPlan ? { job: audioPlan.job } : {}),
            studioCalls: audioPlan.studioCalls,
            keepCalls: plan.keepCalls,
            keepSettings,
            quota: audioPlan.quota,
          },
          effects: unchangedEffects,
        },
      );
    },
  });
}
