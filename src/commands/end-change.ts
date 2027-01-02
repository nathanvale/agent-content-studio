import type { StateCapability, TransactionProof } from "agent-cli-kernel";
import type { stateAddon } from "agent-cli-kernel/addons/state";
import { ArtifactKey } from "../artifact/rules.ts";
import { artifactIn } from "../catalogue/catalogue.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import type { ActiveRunRecord } from "../catalogue/run-record.ts";
import type { RecordedImageStudio } from "../shared/ports.ts";
import { memeRunFrom } from "./meme-flags.ts";
import { notMemeRunText } from "./meme-state.ts";
import { studioForRuns } from "./meme-remove-checks.ts";
import { artifactRemoveRefusal, runRemoveRefusal } from "./meme-remove-text.ts";
import { coordinationCause, stepResult } from "./preflight.ts";
import type { CauseRefused } from "./preflight.ts";
import { spendingAnswerWithFolder } from "./spending-look.ts";
import type { Wiring } from "./wiring.ts";

type OldChange<Effect extends string> = {
  readonly state: ReturnType<typeof stateAddon>;
  readonly capability: StateCapability<Effect>;
  readonly command: string;
  readonly effects: readonly Effect[];
};

type GaveUp<Effect extends string> = {
  readonly ok: true;
  readonly facts: {
    readonly message: string;
    readonly data: {
      readonly artifact: string;
      readonly gaveUp: boolean;
    };
    readonly transaction: TransactionProof<Effect>;
  };
};

type CoordinationRefused = CauseRefused<
  "DOMAIN_CHANGE_HELD" | "DOMAIN_RUN_UNRESOLVED" | "DOMAIN_STATE_UNAVAILABLE"
>;

async function closeOldChange<Effect extends string>(
  { state, capability, command, effects }: OldChange<Effect>,
  key: ArtifactKey,
  words: { readonly gaveUp: string; readonly none: string },
): Promise<GaveUp<Effect> | CoordinationRefused> {
  const reason = "This command only gives up on an earlier change.";
  const outcome = await state.transaction(
    capability,
    {
      command,
      scope: { resources: [{ resource: "artifact", key: key.text }] },
      facts: { artifact: key.text, giveUp: true },
      supersedeUnresolved: true,
    },
    async (transaction) => {
      for (const effect of effects)
        await transaction.notNeeded({ effect, reason });
    },
  );
  if (outcome.kind !== "ran") {
    const refused = coordinationCause(outcome);
    return {
      ok: false,
      causeCode: refused.causeCode,
      message: `Nothing was given up for ${key.text}. ${refused.message}`,
    };
  }
  const gaveUp = (outcome.superseded ?? []).length > 0;
  return {
    ok: true,
    facts: {
      message: gaveUp ? words.gaveUp : words.none,
      data: { artifact: key.text, gaveUp },
      transaction: outcome.proof,
    },
  };
}

async function costSentence(
  studio: RecordedImageStudio,
  record: ActiveRunRecord,
): Promise<
  | { readonly ok: true; readonly text: string }
  | CauseRefused<"DOMAIN_STEP_FAILED">
> {
  if (record.spending === undefined) return { ok: true, text: "" };
  const { run } = record;
  const answer = await stepResult(async () =>
    spendingAnswerWithFolder(studio, run, await studio.look(run)),
  );
  if (!answer.ok) return answer;
  return {
    ok: true,
    text:
      answer.value?.kind === "not-sent"
        ? ""
        : " A picture may still have been paid for, and any cost still counts against the monthly cap. Once the meme is removed, that picture cannot be fetched.",
  };
}

type RunToGiveUp =
  | { readonly ok: true; readonly record: ActiveRunRecord }
  | CauseRefused<
      | "DOMAIN_RUN_KEY_INVALID"
      | "DOMAIN_RUN_UNKNOWN"
      | "DOMAIN_RUN_USED"
      | "DOMAIN_STATE_UNREADABLE"
    >;

async function runToGiveUp(
  catalogue: Catalogue,
  rawRun: string,
): Promise<RunToGiveUp> {
  const parsed = memeRunFrom(rawRun);
  if (!parsed.ok) return parsed;
  const { run } = parsed;
  const removal = await runRemoveRefusal(catalogue, run, `Run ${run.text}`);
  if (removal !== null) return removal;
  const found = catalogue.run(run);
  switch (found.kind) {
    case "missing":
      return {
        ok: false,
        causeCode: "DOMAIN_RUN_UNKNOWN",
        message: `No meme Run ${run.text} is in user state, so there is nothing to give up.`,
      };
    case "unreadable":
      return {
        ok: false,
        causeCode: "DOMAIN_STATE_UNREADABLE",
        message: found.reason,
      };
    case "found":
      return found.value.kind === "active"
        ? { ok: true, record: found.value }
        : {
            ok: false,
            causeCode: "DOMAIN_RUN_USED",
            message:
              found.value.kind === "infographic"
                ? `${notMemeRunText(run)} Nothing was given up.`
                : `Run ${run.text} was removed, so there is nothing to give up.`,
          };
    default: {
      const unhandled: never = found;
      return unhandled;
    }
  }
}

export async function endMakeChange<Effect extends string>(
  change: OldChange<Effect>,
  wiring: Wiring,
  catalogue: Catalogue,
  rawRun: string,
) {
  const found = await runToGiveUp(catalogue, rawRun);
  if (!found.ok) return found;
  const { record } = found;
  const run = record.run.text;
  const studio = await studioForRuns(wiring.ports, [record], {
    otherStudio: "so nothing was given up",
    drawing:
      "so nothing was given up. Wait for it to finish, then run the same command again.",
  });
  if (!studio.ok) return studio;
  const resolved = studio.studios.get(record.run.text);
  if (resolved === undefined)
    return {
      ok: false,
      causeCode: "DOMAIN_RUN_USED",
      message: `Run ${run} has no matching image Studio, so nothing was given up.`,
    } as const;
  const cost = await costSentence(resolved, record);
  if (!cost.ok) return cost;
  const remove = `To remove the whole meme, run meme remove plan ${run}. To remove only this try, add --only-this-try.`;
  return closeOldChange(change, ArtifactKey.forRun(record.run), {
    gaveUp: `Gave up on ${run}. This command sent, drew and deleted nothing.${cost.text} ${remove}`,
    none: `Run ${run} has no unfinished meme make, so nothing changed. ${remove}`,
  });
}

export async function endPromoteChange<Effect extends string>(
  change: OldChange<Effect>,
  catalogue: Catalogue,
  rawArtifact: string,
) {
  const found = artifactIn(catalogue, rawArtifact);
  if (!found.ok) return found;
  const { artifact } = found;
  const key = artifact.key.text;
  if (artifact.kind === "infographic" && artifact.stage === "final")
    return {
      ok: false,
      causeCode: "DOMAIN_YES_UNEXPECTED",
      message: `${key} is already final, so there is nothing to give up on.`,
    } as const;
  if (artifact.kind !== "meme-image")
    return {
      ok: false,
      causeCode: "DOMAIN_YES_UNEXPECTED",
      message: `Only a meme takes --give-up. Run artifact promote ${key} again to finish it.`,
    } as const;
  const removal = await artifactRemoveRefusal(catalogue, artifact);
  if (removal !== null) return removal;
  const remove = `To remove the whole meme, run meme remove plan ${key.slice("art-".length)}. To remove only this try, add --only-this-try.`;
  return closeOldChange(change, artifact.key, {
    gaveUp: `Gave up on approving ${key}. This command uploaded, approved and deleted nothing. Part of its copy may already be in Drive, or still arrive if the upload program is running. ${remove}`,
    none: `${key} has no unfinished artifact promote, so nothing changed. ${remove}`,
  });
}
