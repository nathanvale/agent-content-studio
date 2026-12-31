import { changing, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import type { stateAddon } from "agent-cli-kernel/addons/state";
import {
  ArtifactKey,
  RunKey,
  decideMake,
  requestKeyFor,
} from "../artifact/rules.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import type { Source } from "../catalogue/source.ts";
import { sha256Of } from "../keep/rules.ts";
import type { ResolvedSettings } from "../settings/rules.ts";
import type { StudioPort } from "../shared/ports.ts";
import { previewSource, sourceFlag, timeoutFlag } from "./make-flags.ts";
import {
  coordinationCause,
  endingMessage,
  startStudio,
  unchangedRefusal,
} from "./preflight.ts";
import { jobRecordStations } from "./job-record-stations.ts";
import {
  adapterStation,
  notPreviewStation,
  packStation,
  runKeyStation,
  signInStation,
  settingsChangedStation,
  sourceChangedStation,
  sourceStation,
  stateUnreadableStation,
  studioJobStations,
  successStation,
} from "./stations.ts";
import { jobCoordination, recordAndWait } from "./studio-job.ts";
import type { Wiring } from "./wiring.ts";
import { keepEnding, causeFrom, unknownText } from "./change-ending.ts";
import type { ChangeEnding } from "./change-ending.ts";

const identity = "agent-content-studio.artifact-make";

function shellWord(text: string): string {
  return /^[A-Za-z0-9_./@:+][A-Za-z0-9_./@:+-]*$/.test(text)
    ? text
    : `'${text.replaceAll("'", "'\\''")}'`;
}

type MakeRecorder = {
  record<T>(
    effect: "job.start" | "record.preview",
    operation: () => Promise<T>,
    readBack: (result: T) => Promise<boolean>,
  ): Promise<T>;
};

type MakeRefusal = Extract<ChangeEnding, { readonly kind: "refused" }>;

function makeBlock(catalogue: Catalogue, key: ArtifactKey): MakeRefusal | null {
  const found = catalogue.artifact(key);
  if (found.kind === "unreadable")
    return {
      kind: "refused",
      causeCode: "DOMAIN_STATE_UNREADABLE",
      message: found.reason,
    };
  const decided = decideMake(found.kind === "found" ? found.value.stage : null);
  return decided.ok
    ? null
    : {
        kind: "refused",
        causeCode: "DOMAIN_ARTIFACT_NOT_PREVIEW",
        message: `${key.text}: ${decided.cause}. ${decided.repair}`,
      };
}

function jobMismatch(causeCode: string, run: RunKey): string | undefined {
  switch (causeCode) {
    case "DOMAIN_JOB_NOT_LISTED":
      return `The Studio does not list the Job of Run ${run.text}`;
    case "DOMAIN_JOB_NOT_RECORDED":
      return `The Studio lists a Job for Run ${run.text} that user state does not record`;
    default:
      return undefined;
  }
}

function jobRefusalMessage(
  catalogue: Catalogue,
  run: RunKey,
  refusal: { readonly causeCode: string; readonly message: string },
): string {
  const key = ArtifactKey.forRun(run);
  const mismatch = jobMismatch(refusal.causeCode, run);
  const recorded = catalogue.artifact(key);
  return mismatch !== undefined &&
    recorded.kind === "found" &&
    recorded.value.stage === "preview"
    ? `${mismatch}, and Preview ${key.text} is already recorded for that Run. Run artifact promote ${key.text} to use it; start a new Run with artifact make without --run only to make another Preview.`
    : refusal.message;
}

async function makePreview(
  transaction: MakeRecorder,
  found: {
    readonly studio: StudioPort;
    readonly catalogue: Catalogue;
    readonly wiring: Wiring;
    readonly key: ArtifactKey;
    readonly requestKey: string;
    readonly source: Source;
    readonly settings: ResolvedSettings;
    readonly timeoutSeconds: number | undefined;
    readonly signal: AbortSignal;
  },
): Promise<ChangeEnding> {
  const { catalogue, key, source } = found;
  const blocked = makeBlock(catalogue, key);
  if (blocked !== null) return blocked;
  const ending = await recordAndWait(transaction, found);
  if (ending.kind === "refused") return ending;
  if (ending.kind !== "completed") return { kind: "ended", ending };
  const audio = ending.job.audio;
  const audioSha256 = sha256Of(audio);
  await transaction.record(
    "record.preview",
    async () => {
      await catalogue.writeBytes(
        catalogue.sourcePath(key),
        new TextEncoder().encode(source.text),
      );
      await catalogue.writeBytes(catalogue.audioPath(key, "preview"), audio);
      await catalogue.writeArtifact({
        key,
        stage: "preview",
        kind: "audio-overview",
        jobKey: ending.job.key,
        audioSha256,
        provenance: {
          sourceName: source.name,
          sourceSha256: source.sha256,
          studio: found.studio.capabilities.studio,
          settings: found.settings,
        },
        kept: null,
      });
    },
    () => {
      const back = catalogue.artifact(key);
      const bytes = catalogue.readBytes(catalogue.audioPath(key, "preview"));
      return Promise.resolve(
        back.kind === "found" &&
          back.value.stage === "preview" &&
          bytes.kind === "read" &&
          sha256Of(bytes.bytes) === audioSha256,
      );
    },
  );
  return { kind: "ended", ending };
}

export function artifactMake(
  state: ReturnType<typeof stateAddon>,
  wiring: Wiring,
  catalogue: Catalogue,
) {
  return changing({
    identity,
    route: ["artifact", "make"],
    summary:
      "Make a Preview from one Markdown Source through a Studio Job, or resume the Job of an earlier Run.",
    input: {
      ...emptyInput,
      options: [
        sourceFlag,
        {
          name: "--run",
          aliases: [],
          summary:
            "The Run key; give an earlier Run's key to resume its Job instead of creating another.",
          required: false,
          repeatable: false,
          value: {
            kind: "string",
            minLength: 1,
            maxLength: 64,
            choices: null,
            pattern: null,
          },
        },
        timeoutFlag,
      ],
    },
    capabilities: { programs: true },
    effectClass: "external",
    effects: ["job.start", "record.preview"],
    ifNoResult: state.descriptor.ifNoResult,
    heldLockCause: "DOMAIN_CHANGE_HELD",
    unresolvedCaseCause: "DOMAIN_RUN_UNRESOLVED",
    stations: [
      successStation(
        identity,
        "The Studio Job completed and the Preview is recorded.",
      ),
      adapterStation(identity),
      signInStation(identity),
      sourceStation(identity),
      sourceChangedStation(identity),
      settingsChangedStation(identity),
      ...jobRecordStations(identity, {
        notListed:
          "If state report shows a Preview for this Run, promote it with artifact promote. Otherwise run the same command again first, because a Studio can list a Job late. If the Job is still not listed, start a new Run: run artifact make without --run, and promote the new Preview.",
        notRecorded:
          "If state report shows a Preview for this Run, promote it with artifact promote. Otherwise start a new Run: run artifact make without --run, and promote the new Preview.",
      }),
      runKeyStation(identity),
      packStation(identity),
      notPreviewStation(identity),
      stateUnreadableStation(identity),
      ...studioJobStations(identity, {
        rerun: "artifact make --source <file> --run <key>",
        failedRepair:
          "Run state report to see the failed Job, then start a new Run: run artifact make again without --run.",
      }),
    ],
    run: async (input, context) => {
      const refuse = (
        causeCode:
          | "DOMAIN_ADAPTER_MISSING"
          | "DOMAIN_SIGN_IN_NEEDED"
          | "DOMAIN_SOURCE_UNREADABLE"
          | "DOMAIN_SOURCE_CHANGED"
          | "DOMAIN_SETTINGS_CHANGED"
          | "DOMAIN_JOB_NOT_LISTED"
          | "DOMAIN_JOB_NOT_RECORDED"
          | "DOMAIN_RUN_KEY_INVALID"
          | "DOMAIN_PACK_UNREADABLE"
          | "DOMAIN_ARTIFACT_NOT_PREVIEW"
          | "DOMAIN_STATE_UNREADABLE"
          | "DOMAIN_JOB_LIMIT_REACHED"
          | "DOMAIN_STEP_FAILED"
          | "DOMAIN_CHANGE_HELD"
          | "DOMAIN_RUN_UNRESOLVED"
          | "DOMAIN_STATE_UNAVAILABLE",
        message: string,
      ) =>
        context.result(
          { commandIdentity: identity, causeCode },
          { message, data: null, effects: unchangedEffects },
        );
      const run = RunKey.parse(input["--run"] ?? wiring.mint.runKey());
      if (!run.ok)
        return refuse("DOMAIN_RUN_KEY_INVALID", `${run.cause}. ${run.repair}`);
      const memeRun = catalogue.run(run.value);
      if (memeRun.kind === "unreadable")
        return refuse("DOMAIN_STATE_UNREADABLE", memeRun.reason);
      if (memeRun.kind === "found")
        return refuse(
          "DOMAIN_RUN_KEY_INVALID",
          `Run ${run.value.text} is ${memeRun.value.kind === "infographic" ? "an infographic" : "a meme"} Run. Leave out --run to start a new Run.`,
        );
      const inputs = previewSource(input["--source"], wiring);
      if (!inputs.ok) return refuse(inputs.causeCode, inputs.message);
      const { source, settings } = inputs;
      const key = ArtifactKey.forRun(run.value);
      const blocked = makeBlock(catalogue, key);
      if (blocked !== null) return refuse(blocked.causeCode, blocked.message);
      const requestKey = requestKeyFor(run.value.text, "preview");
      const start = await startStudio(
        wiring.ports,
        context.programs.inspect,
        catalogue,
        {
          requestKey,
          sourceSha256: source.sha256,
          settings,
        },
      );
      if (!start.ok)
        return refuse(
          start.causeCode,
          jobRefusalMessage(catalogue, run.value, start),
        );
      const work = keepEnding<ChangeEnding>(causeFrom);
      const outcome = await state.transaction(
        context.state,
        {
          command: identity,
          scope: jobCoordination(key, start.studio),
          facts: { run: run.value.text, artifact: key.text },
          supersedeUnresolved: true,
        },
        (transaction) =>
          work.run(() =>
            makePreview(transaction, {
              studio: start.studio,
              catalogue,
              wiring,
              key,
              requestKey,
              source,
              settings,
              timeoutSeconds: input["--timeout"],
              signal: context.signal,
            }),
          ),
      );
      const nothing = `Nothing was made for Run ${run.value.text}`;
      if (outcome.kind !== "ran") {
        const refused = coordinationCause(outcome);
        return refuse(refused.causeCode, `${nothing}. ${refused.message}`);
      }
      const rerun = `artifact make --source ${shellWord(input["--source"])} --run ${run.value.text}`;
      const proof = outcome.proof;
      const facts = { idempotencyKey: run.value.text };
      if (proof.transactionState === "unchanged") {
        const refused = unchangedRefusal(work.result(), nothing);
        return refuse(
          refused.causeCode,
          jobRefusalMessage(catalogue, run.value, refused),
        );
      }
      if (proof.transactionState === "partially-completed") {
        const ended = endingMessage(outcome, work.result(), rerun);
        return context.result(
          { commandIdentity: identity, causeCode: ended.causeCode },
          {
            message: `Run ${run.value.text}: ${ended.message}`,
            data: null,
            transaction: proof,
            ...facts,
          },
        );
      }
      if (proof.transactionState === "unknown")
        return context.result(
          { commandIdentity: identity, causeCode: "DOMAIN_CHANGE_UNCONFIRMED" },
          {
            message: `Run ${run.value.text} ${unknownText(outcome, work.result(), rerun)}`,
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
          message: `Preview ${key.text} is ready.`,
          data: {
            run: run.value.text,
            artifact: key.text,
            stage: "preview",
            settings,
          },
          transaction: proof,
          ...facts,
        },
      );
    },
  });
}
