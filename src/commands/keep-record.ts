import {
  changing,
  emptyInput,
  station,
  unchangedEffects,
} from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import type { stateAddon } from "agent-cli-kernel/addons/state";
import { ArtifactKey } from "../artifact/rules.ts";
import type { ArtifactRecord } from "../catalogue/artifact-record.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import { keepRecordPlan } from "../keep/check-rules.ts";
import type { KeepRecordEntry } from "../keep/check-rules.ts";
import { causes } from "./causes.ts";
import { causeFrom, keepEnding, unknownText } from "./change-ending.ts";
import type { NotRun } from "./change-ending.ts";
import { keepCheckFor } from "./keep-check-for.ts";
import { coordinationCause, endingMessage } from "./preflight.ts";
import {
  adapterStation,
  coordinationStations,
  keepRefusedStation,
  partialStation,
  repairAction,
  stateUnreadableStation,
  stepStation,
  successStation,
  words,
} from "./stations.ts";
import type { Wiring } from "./wiring.ts";

const identity = "agent-content-studio.keep-record";

const keepRecordYesFlag = {
  name: "--yes",
  aliases: [],
  summary:
    "Your yes: the fingerprint that keep check gave for the exact list of Keep places to save.",
  required: true,
  repeatable: false,
  value: {
    kind: "string",
    minLength: 1,
    maxLength: 64,
    choices: null,
    pattern: null,
  },
} as const;

function keepRecordYesStation() {
  const repair =
    "Run keep check to inspect saved copies and get a fresh yesCommand, then run keep record with that --yes.";
  return station(causes, {
    ...words(
      identity,
      "DOMAIN_YES_MISMATCH",
      "The --yes fingerprint does not match the current list of found Keep places to save.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_YES_MISMATCH",
    guidance: repairAction(repair),
  });
}

type RecordEnding =
  | { readonly kind: "saved"; readonly count: number }
  | { readonly kind: "yes-mismatch"; readonly message: string }
  | {
      readonly kind: "refused";
      readonly causeCode: "DOMAIN_STATE_UNREADABLE";
      readonly message: string;
    }
  | { readonly kind: "threw"; readonly reason: string };

type RecordTransaction = {
  record<T>(
    effect: "record.kept",
    operation: () => Promise<T>,
    readBack: (result: T) => Promise<boolean>,
  ): Promise<T>;
};

async function savePlaces(
  transaction: RecordTransaction,
  catalogue: Catalogue,
  entries: readonly KeepRecordEntry[],
): Promise<RecordEnding> {
  const updates: {
    readonly key: ArtifactKey;
    readonly record: ArtifactRecord;
  }[] = [];
  for (const entry of entries) {
    const parsedKey = ArtifactKey.parse(entry.artifact);
    if (!parsedKey.ok)
      return {
        kind: "refused",
        causeCode: "DOMAIN_STATE_UNREADABLE",
        message: `${parsedKey.cause}. ${parsedKey.repair}`,
      };
    const loaded = catalogue.artifact(parsedKey.value);
    if (loaded.kind !== "found")
      return {
        kind: "refused",
        causeCode: "DOMAIN_STATE_UNREADABLE",
        message: `The record of ${entry.artifact} cannot be read inside its lock. Run keep check again.`,
      };
    const fresh = loaded.value;
    if (
      fresh.stage !== "final" ||
      fresh.kept === null ||
      fresh.kept.contentHash !== entry.contentHash ||
      fresh.kept.place !== undefined
    )
      return {
        kind: "yes-mismatch",
        message: `Nothing was recorded: ${entry.artifact} changed or already has a saved Keep place. Run keep check to get a fresh yesCommand.`,
      };
    updates.push({
      key: parsedKey.value,
      record: {
        ...fresh,
        kept: {
          name: fresh.kept.name,
          contentHash: fresh.kept.contentHash,
          place: entry.place,
        },
      },
    });
  }
  await transaction.record(
    "record.kept",
    async () => {
      for (const update of updates)
        await catalogue.writeArtifact(update.record);
    },
    () =>
      Promise.resolve(
        updates.every((update) => {
          const back = catalogue.artifact(update.key);
          return (
            back.kind === "found" &&
            back.value.kept?.place === update.record.kept?.place
          );
        }),
      ),
  );
  return { kind: "saved", count: updates.length };
}

function unchangedCause(
  ending: RecordEnding | NotRun,
  nothing: string,
): {
  readonly causeCode:
    | "DOMAIN_STATE_UNREADABLE"
    | "DOMAIN_STEP_FAILED"
    | "DOMAIN_STATE_UNAVAILABLE";
  readonly message: string;
} {
  if (ending.kind === "refused")
    return { causeCode: ending.causeCode, message: ending.message };
  if (ending.kind === "threw")
    return {
      causeCode: "DOMAIN_STEP_FAILED",
      message: `${nothing}: ${ending.reason}.`,
    };
  return { causeCode: "DOMAIN_STATE_UNAVAILABLE", message: `${nothing}.` };
}

export function keepRecord(
  state: ReturnType<typeof stateAddon>,
  wiring: Wiring,
  catalogue: Catalogue,
) {
  return changing({
    identity,
    route: ["keep", "record"],
    summary:
      "Save the Drive places that keep check found into local Artifact records. Changes nothing in Drive and never replaces a saved place.",
    input: { ...emptyInput, options: [keepRecordYesFlag] },
    capabilities: { programs: true },
    effectClass: "repository-local",
    effects: ["record.kept"],
    ifNoResult: state.descriptor.ifNoResult,
    heldLockCause: "DOMAIN_CHANGE_HELD",
    unresolvedCaseCause: "DOMAIN_RUN_UNRESOLVED",
    stations: [
      successStation(
        identity,
        "The found Keep places were saved in the local Artifact records.",
      ),
      keepRecordYesStation(),
      adapterStation(identity),
      keepRefusedStation(identity),
      stateUnreadableStation(identity),
      stepStation(identity),
      partialStation(identity, "keep record --yes <fingerprint>"),
      ...coordinationStations(identity, "keep record --yes <fingerprint>"),
    ],
    run: async (input, context) => {
      const refuse = (
        causeCode:
          | "DOMAIN_YES_MISMATCH"
          | "DOMAIN_ADAPTER_MISSING"
          | "DOMAIN_KEEP_REFUSED"
          | "DOMAIN_STATE_UNREADABLE"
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
      const checked = await keepCheckFor(
        wiring.ports.keep,
        (request) => context.programs.inspect(request),
        catalogue,
      );
      if (!checked.ok) return refuse(checked.causeCode, checked.message);
      const plan = keepRecordPlan(checked.rows);
      if (plan === null || input["--yes"] !== plan.fingerprint)
        return refuse(
          "DOMAIN_YES_MISMATCH",
          "Nothing was recorded: --yes does not match the current list of found Keep places. Run keep check to review what would be recorded and get a fresh yesCommand.",
        );
      const rerun = `keep record --yes ${plan.fingerprint}`;
      const work = keepEnding<RecordEnding>(causeFrom);
      const outcome = await state.transaction(
        context.state,
        {
          command: identity,
          scope: {
            resources: plan.entries.map((entry) => ({
              resource: "artifact",
              key: entry.artifact,
            })),
          },
          facts: {
            fingerprint: plan.fingerprint,
            artifacts: plan.entries.map((entry) => entry.artifact),
          },
        },
        (transaction) =>
          work.run(() => savePlaces(transaction, catalogue, plan.entries)),
      );
      const nothing = "No Keep places were recorded";
      if (outcome.kind !== "ran") {
        const refused = coordinationCause(outcome);
        return refuse(refused.causeCode, `${nothing}. ${refused.message}`);
      }
      const proof = outcome.proof;
      const ending = work.result();
      const changeEnding =
        ending.kind === "threw" ? ending : ({ kind: "not-run" } as const);
      const facts = { idempotencyKey: plan.fingerprint };
      switch (proof.transactionState) {
        case "unchanged": {
          if (ending.kind === "yes-mismatch")
            return refuse("DOMAIN_YES_MISMATCH", ending.message);
          const refused = unchangedCause(ending, nothing);
          return refuse(refused.causeCode, refused.message);
        }
        case "partially-completed": {
          const ended = endingMessage(outcome, changeEnding, rerun);
          return context.result(
            { commandIdentity: identity, causeCode: "DOMAIN_CHANGE_PARTIAL" },
            {
              message: ended.message,
              data: null,
              transaction: proof,
              ...facts,
            },
          );
        }
        case "unknown":
          return context.result(
            {
              commandIdentity: identity,
              causeCode: "DOMAIN_CHANGE_UNCONFIRMED",
            },
            {
              message: `Recording Keep places ${unknownText(outcome, changeEnding, rerun)}`,
              data: null,
              transaction: proof,
              ...facts,
            },
          );
        case "completed":
        default:
          return context.result(
            {
              commandIdentity: identity,
              causeCode:
                "SUCCESS_COMPLETED" satisfies keyof typeof commonCauses,
            },
            {
              message: `Saved ${String(plan.entries.length)} Keep ${plan.entries.length === 1 ? "place" : "places"} in local Artifact records.`,
              data: { recorded: plan.entries, fingerprint: plan.fingerprint },
              transaction: proof,
              ...facts,
            },
          );
      }
    },
  });
}
