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
import { causeFrom, keepEnding, stateText } from "./change-ending.ts";
import type { NotRun } from "./change-ending.ts";
import { keepCheckFor } from "./keep-check-for.ts";
import { coordinationCause } from "./preflight.ts";
import {
  adapterStation,
  coordinationStations,
  handoff,
  keepRefusedStation,
  repairAction,
  stateUnreadableStation,
  stepStation,
  successStation,
  words,
} from "./stations.ts";
import type { Wiring } from "./wiring.ts";

const identity = "agent-content-studio.keep-record";

const freshYesRepair =
  "Run keep check to get a fresh yesCommand, then run keep record with that --yes.";

const keepRecordYesFlag = {
  name: "--yes",
  aliases: [],
  summary:
    "Your yes: the fingerprint that keep check gave for the exact list of valid copy Drive IDs to save.",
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
      "The --yes fingerprint does not match the current list of valid copy Drive IDs to save.",
      repair,
    ),
    commandIdentity: identity,
    causeCode: "DOMAIN_YES_MISMATCH",
    guidance: repairAction(repair),
  });
}

function keepRecordPartialStation() {
  const trigger =
    "An earlier step is confirmed and a later step never started.";
  return station(causes, {
    ...words(identity, "DOMAIN_CHANGE_PARTIAL", trigger, freshYesRepair),
    commandIdentity: identity,
    causeCode: "DOMAIN_CHANGE_PARTIAL",
    guidance: handoff(trigger, freshYesRepair),
  });
}

function keepRecordUnconfirmedStation() {
  const trigger =
    "Saving the copy Drive IDs started and was not confirmed for every Artifact record.";
  return station(causes, {
    ...words(identity, "DOMAIN_CHANGE_UNCONFIRMED", trigger, freshYesRepair),
    commandIdentity: identity,
    causeCode: "DOMAIN_CHANGE_UNCONFIRMED",
    guidance: handoff(trigger, freshYesRepair),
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
        message: `Nothing was recorded: ${entry.artifact} changed or already has a saved copy Drive ID. ${freshYesRepair}`,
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
      "Save the Drive IDs of valid copies that keep check found into local Artifact records. Changes nothing in Drive and never replaces a saved Drive ID.",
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
        "The valid copy Drive IDs were saved in the local Artifact records.",
      ),
      keepRecordYesStation(),
      adapterStation(identity),
      keepRefusedStation(identity),
      stateUnreadableStation(identity),
      stepStation(identity),
      keepRecordPartialStation(),
      keepRecordUnconfirmedStation(),
      ...coordinationStations(identity, "keep check").filter(
        (entry) => entry.causeCode !== "DOMAIN_CHANGE_UNCONFIRMED",
      ),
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
          `Nothing was recorded: --yes does not match the current list of valid copy Drive IDs. ${freshYesRepair}`,
        );
      const checkedArtifacts = checked.rows.flatMap((row) =>
        row.artifact === null ? [] : [row.artifact],
      );
      const work = keepEnding<RecordEnding>(causeFrom);
      const outcome = await state.transaction(
        context.state,
        {
          command: identity,
          scope: {
            resources: checkedArtifacts.map((key) => ({
              resource: "artifact",
              key,
            })),
          },
          facts: {
            fingerprint: plan.fingerprint,
            artifacts: plan.entries.map((entry) => entry.artifact),
          },
          supersedeUnresolved: true,
        },
        (transaction) =>
          work.run(() => savePlaces(transaction, catalogue, plan.entries)),
      );
      const nothing = "No copy Drive IDs were recorded";
      if (outcome.kind !== "ran") {
        const refused = coordinationCause(outcome);
        return refuse(refused.causeCode, `${nothing}. ${refused.message}`);
      }
      const proof = outcome.proof;
      const ending = work.result();
      const reasonDetail = ending.kind === "threw" ? `: ${ending.reason}` : "";
      const facts = { idempotencyKey: plan.fingerprint };
      switch (proof.transactionState) {
        case "unchanged": {
          if (ending.kind === "yes-mismatch")
            return refuse("DOMAIN_YES_MISMATCH", ending.message);
          const refused = unchangedCause(ending, nothing);
          return refuse(refused.causeCode, refused.message);
        }
        case "partially-completed": {
          const detail = `The change stopped before its last step${reasonDetail}. ${freshYesRepair}`;
          const statePrefix = stateText(outcome, detail);
          return context.result(
            { commandIdentity: identity, causeCode: "DOMAIN_CHANGE_PARTIAL" },
            {
              message: `${statePrefix} ${detail}`.trimStart(),
              data: null,
              transaction: proof,
              ...facts,
            },
          );
        }
        case "unknown": {
          const detail = `Saving copy Drive IDs is not confirmed${reasonDetail}. ${freshYesRepair}`;
          const statePrefix = stateText(outcome, detail);
          return context.result(
            {
              commandIdentity: identity,
              causeCode: "DOMAIN_CHANGE_UNCONFIRMED",
            },
            {
              message: `${statePrefix} ${detail}`.trimStart(),
              data: null,
              transaction: proof,
              ...facts,
            },
          );
        }
        case "completed":
        default:
          return context.result(
            {
              commandIdentity: identity,
              causeCode:
                "SUCCESS_COMPLETED" satisfies keyof typeof commonCauses,
            },
            {
              message: `Saved ${String(plan.entries.length)} copy ${plan.entries.length === 1 ? "Drive ID" : "Drive IDs"} in local Artifact records.`,
              data: { recorded: plan.entries, fingerprint: plan.fingerprint },
              transaction: proof,
              ...facts,
            },
          );
      }
    },
  });
}
