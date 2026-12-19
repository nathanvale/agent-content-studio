import { changing, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import type { stateAddon } from "agent-cli-kernel/addons/state";
import { ArtifactKey, RunKey, requestKeyFor } from "../artifact/rules.ts";
import type { Catalogue } from "./catalogue.ts";
import { coordinationCause, endingMessage, startStudio } from "./preflight.ts";
import { sha256Of } from "./source.ts";
import {
  coordinationStations,
  adapterStation,
  jobFailedStation,
  jobLimitStation,
  packStation,
  pendingStation,
  runKeyStation,
  signInStation,
  sourceStation,
  successStation,
} from "./stations.ts";
import { recordAndWait } from "./studio-job.ts";
import type { JobEnding } from "./studio-job.ts";
import { previewSource, sourceFlag, timeoutFlag } from "./make-flags.ts";
import type { Wiring } from "./wiring.ts";

const identity = "agent-content-studio.artifact-make";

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
            "The Run ID; give an earlier Run's ID to resume its Job instead of creating another.",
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
    capabilities: {},
    effectClass: "external",
    effects: ["job.start", "record.preview"],
    ifNoResult: state.descriptor.ifNoResult,
    heldLockCause: "DOMAIN_RUN_HELD",
    unresolvedCaseCause: "DOMAIN_RUN_UNRESOLVED",
    stations: [
      successStation(
        identity,
        "The Studio Job completed and the Preview is recorded.",
      ),
      adapterStation(identity),
      signInStation(identity),
      sourceStation(identity),
      runKeyStation(identity),
      packStation(identity),
      jobLimitStation(identity),
      pendingStation(identity),
      jobFailedStation(identity),
      ...coordinationStations(identity),
    ],
    run: async (input, context) => {
      const refuse = (
        causeCode:
          | "DOMAIN_ADAPTER_MISSING"
          | "DOMAIN_SIGN_IN_NEEDED"
          | "DOMAIN_SOURCE_UNREADABLE"
          | "DOMAIN_RUN_ID_INVALID"
          | "DOMAIN_PACK_UNREADABLE"
          | "DOMAIN_JOB_LIMIT_REACHED"
          | "DOMAIN_RUN_HELD"
          | "DOMAIN_RUN_UNRESOLVED"
          | "DOMAIN_STATE_UNAVAILABLE",
        message: string,
      ) =>
        context.result(
          { commandIdentity: identity, causeCode },
          { message, data: null, effects: unchangedEffects },
        );
      const run = RunKey.parse(input["--run"] ?? wiring.mint.runId());
      if (!run.ok)
        return refuse("DOMAIN_RUN_ID_INVALID", `${run.cause}. ${run.repair}`);
      const inputs = previewSource(input["--source"], wiring);
      if (!inputs.ok) return refuse(inputs.causeCode, inputs.message);
      const { source, settings } = inputs;
      const requestKey = requestKeyFor(run.value.text, "preview");
      const start = await startStudio(wiring.ports, requestKey);
      if (!start.ok) return refuse(start.causeCode, start.message);
      const id = ArtifactKey.forRun(run.value);
      let ending: JobEnding | undefined;
      const outcome = await state.transaction(
        context.state,
        {
          command: identity,
          scope: { resources: [{ resource: "run", key: run.value.text }] },
          facts: { run: run.value.text, artifact: id.text },
          supersedeUnresolved: true,
        },
        async (transaction) => {
          ending = await recordAndWait(transaction, {
            start,
            catalogue,
            wiring,
            requestKey,
            source,
            settings,
            timeoutSeconds: input["--timeout"],
            signal: context.signal,
          });
          if (ending.kind !== "completed") return;
          const audio = ending.job.audio;
          const record = {
            id,
            stage: "preview",
            jobId: ending.job.id,
            audioSha256: sha256Of(audio),
            provenance: {
              sourceName: source.name,
              sourceSha256: source.sha256,
              studio: start.studio.capabilities.studio,
              settings: settings,
            },
            kept: null,
          } as const;
          await transaction.record(
            "record.preview",
            async () => {
              await catalogue.writeBytes(
                catalogue.sourcePath(id),
                new TextEncoder().encode(source.text),
              );
              await catalogue.writeBytes(
                catalogue.audioPath(id, "preview"),
                audio,
              );
              await catalogue.writeArtifact(record);
            },
            () => {
              const back = catalogue.artifact(id);
              const bytes = catalogue.readBytes(
                catalogue.audioPath(id, "preview"),
              );
              return Promise.resolve(
                back.kind === "found" &&
                  back.value.stage === "preview" &&
                  bytes.kind === "read" &&
                  sha256Of(bytes.bytes) === record.audioSha256,
              );
            },
          );
        },
      );
      if (outcome.kind !== "ran")
        return refuse(
          coordinationCause(outcome.kind),
          `Nothing was made for Run ${run.value.text}: ${outcome.kind}.`,
        );
      const proof = outcome.proof;
      const facts = { idempotencyKey: run.value.text };
      if (proof.transactionState === "unchanged")
        return refuse(
          "DOMAIN_STATE_UNAVAILABLE",
          `Nothing was made for Run ${run.value.text}.`,
        );
      if (proof.transactionState === "partially-completed") {
        const ended = endingMessage(ending);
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
            message: `Run ${run.value.text} is not confirmed; run artifact make --source ${input["--source"]} --run ${run.value.text} again to resume it.`,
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
          message: `Preview ${id.text} is ready.`,
          data: {
            run: run.value.text,
            artifact: id.text,
            stage: "preview",
            settings: settings,
          },
          transaction: proof,
          ...facts,
        },
      );
    },
  });
}
