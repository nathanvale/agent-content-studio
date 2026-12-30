import { join } from "node:path";
import { command, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import { ArtifactKey } from "../artifact/rules.ts";
import type { RunKey } from "../artifact/rules.ts";
import type { MemeImageRecord } from "../catalogue/artifact-record.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import { reactionFolderBlock } from "../reaction/folder-check.ts";
import { readReactionSlot } from "../reaction/folder.ts";
import type { ReactionFolderRefused } from "../reaction/folder.ts";
import {
  parseReactionWords,
  reactionChoiceOf,
  reactionChoices,
  reactionFromOf,
  reactionFromValues,
  reactionLabelOf,
  reactionPlanSha256Of,
  reactionValueOf,
  reactionWordsLimit,
} from "../reaction/rules.ts";
import type { ReactionSlot, ReactionValue } from "../reaction/rules.ts";
import { memeRunFrom, runArgument } from "./meme-flags.ts";
import { runRemoveRefusal } from "./meme-remove-text.ts";
import {
  memeRunStation,
  reactionFolderStation,
  reactionNotFinalStation,
  reactionRefusedStation,
  runRecordStation,
  runUnknownStation,
} from "./meme-stations.ts";
import type { CauseRefused } from "./preflight.ts";
import {
  folderBlockRefusal,
  privateFolderSettingRefusal,
} from "./private-folder-settings.ts";
import { stateUnreadableStation, unchangedStation } from "./stations.ts";
import type { Wiring } from "./wiring.ts";

const planIdentity = "agent-content-studio.meme-reaction-plan";

const fromFlag = {
  name: "--from",
  aliases: [],
  summary: "Whose Reaction this is: sender or recipient.",
  required: false,
  repeatable: false,
  value: {
    kind: "string",
    minLength: 1,
    maxLength: 16,
    choices: [...reactionFromValues],
    pattern: null,
  },
} as const;

const asFlag = {
  name: "--as",
  aliases: [],
  summary: "How the meme went down: loved, liked or fell-flat.",
  required: false,
  repeatable: false,
  value: {
    kind: "string",
    minLength: 1,
    maxLength: 16,
    choices: [...reactionChoices],
    pattern: null,
  },
} as const;

const wordsFlag = {
  name: "--words",
  aliases: [],
  summary: `Optional one-line note of 1 to ${String(reactionWordsLimit)} characters with no control characters.`,
  required: false,
  repeatable: false,
  value: {
    kind: "string",
    minLength: 1,
    maxLength: 4096,
    choices: null,
    pattern: null,
  },
} as const;

const runningGagFlag = {
  name: "--running-gag",
  aliases: [],
  summary: "Mark or unmark this meme as a running gag: on or off.",
  required: false,
  repeatable: false,
  value: {
    kind: "string",
    minLength: 1,
    maxLength: 8,
    choices: ["on", "off"],
    pattern: null,
  },
} as const;

export const reactionPlanFlags = [
  fromFlag,
  asFlag,
  wordsFlag,
  runningGagFlag,
] as const;

type ReactionInput = {
  readonly run: string;
  readonly "--from"?: string | undefined;
  readonly "--as"?: string | undefined;
  readonly "--words"?: string | undefined;
  readonly "--running-gag"?: string | undefined;
};

type ParsedReactionTarget = {
  readonly slot: ReactionSlot;
  readonly next: ReactionValue;
};

function parseReactionFlags(
  input: ReactionInput,
):
  | { readonly ok: true; readonly value: ParsedReactionTarget }
  | CauseRefused<"DOMAIN_REACTION_INVALID"> {
  const hasPerson =
    input["--from"] !== undefined ||
    input["--as"] !== undefined ||
    input["--words"] !== undefined;
  const hasGag = input["--running-gag"] !== undefined;
  if (hasPerson && hasGag)
    return {
      ok: false,
      causeCode: "DOMAIN_REACTION_INVALID",
      message:
        "Pass either --from and --as (with optional --words) or --running-gag, never both.",
    };
  if (!hasPerson && !hasGag)
    return {
      ok: false,
      causeCode: "DOMAIN_REACTION_INVALID",
      message:
        "Pass either --from <sender|recipient> --as <loved|liked|fell-flat> or --running-gag <on|off>.",
    };
  if (hasGag) {
    if (input["--running-gag"] !== "on" && input["--running-gag"] !== "off")
      return {
        ok: false,
        causeCode: "DOMAIN_REACTION_INVALID",
        message: "Pass --running-gag with on or off.",
      };
    return {
      ok: true,
      value: {
        slot: "running-gag",
        next: {
          kind: "running-gag",
          runningGag: input["--running-gag"] === "on",
        },
      },
    };
  }
  const from = reactionFromOf(input["--from"]);
  if (from === undefined)
    return {
      ok: false,
      causeCode: "DOMAIN_REACTION_INVALID",
      message: `Pass --from with one of ${reactionFromValues.join(", ")}.`,
    };
  const choice = reactionChoiceOf(input["--as"]);
  if (choice === undefined)
    return {
      ok: false,
      causeCode: "DOMAIN_REACTION_INVALID",
      message: `Pass --as with one of ${reactionChoices.join(", ")} (🏆 loved it, 👍 liked it, 👎 fell flat).`,
    };
  const parsedWords = parseReactionWords(input["--words"]);
  if (!parsedWords.ok)
    return {
      ok: false,
      causeCode: "DOMAIN_REACTION_INVALID",
      message: parsedWords.message,
    };
  return {
    ok: true,
    value: {
      slot: from,
      next: { kind: "person", from, choice, words: parsedWords.value },
    },
  };
}

export function reactionFolderRefusal(
  problem: ReactionFolderRefused,
  where: string,
): CauseRefused<"DOMAIN_REACTION_FOLDER"> {
  switch (problem.status) {
    case "no-private-folder":
      return {
        ok: false,
        causeCode: "DOMAIN_REACTION_FOLDER",
        message: `No private folder is set in ${where}, so nothing was recorded.`,
      };
    case "folder-missing":
      return {
        ok: false,
        causeCode: "DOMAIN_REACTION_FOLDER",
        message: `The private folder ${problem.path} is missing, so nothing was recorded. Create that folder or update private-folder in ${where}, then run this command again.`,
      };
    case "not-readable":
      return {
        ok: false,
        causeCode: "DOMAIN_REACTION_FOLDER",
        message: `${problem.path} is not readable (${problem.reason}), so nothing was recorded. Repair or move away what is at that path, then run this command again.`,
      };
    default: {
      const unhandled: never = problem;
      return unhandled;
    }
  }
}

type FinalMemeFound =
  | {
      readonly ok: true;
      readonly run: RunKey;
      readonly artifact: MemeImageRecord;
    }
  | CauseRefused<
      | "DOMAIN_RUN_KEY_INVALID"
      | "DOMAIN_RUN_UNKNOWN"
      | "DOMAIN_STATE_UNREADABLE"
      | "DOMAIN_REACTION_INVALID"
      | "DOMAIN_ARTIFACT_NOT_FINAL"
    >;

export function findReactionMeme(
  catalogue: Catalogue,
  rawRun: string,
): FinalMemeFound {
  const parsed = memeRunFrom(rawRun);
  if (!parsed.ok) return parsed;
  const key = ArtifactKey.forRun(parsed.run);
  const found = catalogue.artifact(key);
  switch (found.kind) {
    case "missing": {
      const runRecord = catalogue.run(parsed.run);
      if (runRecord.kind === "found" && runRecord.value.kind === "left")
        return {
          ok: false,
          causeCode: "DOMAIN_RUN_UNKNOWN",
          message: `Meme Run ${parsed.run.text} was removed, so no Reaction can be recorded for it.`,
        };
      return {
        ok: false,
        causeCode: "DOMAIN_RUN_UNKNOWN",
        message: `No meme Run ${parsed.run.text} with a saved picture is in user state.`,
      };
    }
    case "unreadable":
      return {
        ok: false,
        causeCode: "DOMAIN_STATE_UNREADABLE",
        message: found.reason,
      };
    case "found":
      if (found.value.kind !== "meme-image")
        return {
          ok: false,
          causeCode: "DOMAIN_REACTION_INVALID",
          message: `Artifact ${key.text} is ${found.value.kind}, not a meme image. Reactions apply only to final meme images.`,
        };
      if (found.value.stage !== "final")
        return {
          ok: false,
          causeCode: "DOMAIN_ARTIFACT_NOT_FINAL",
          message: `Artifact ${key.text} is still a Preview. Approve it with artifact promote plan ${key.text} first.`,
        };
      return { ok: true, run: parsed.run, artifact: found.value };
    default: {
      const unhandled: never = found;
      return unhandled;
    }
  }
}

export function reactionViewOf(value: ReactionValue | null) {
  if (value === null) return null;
  return value.kind === "running-gag"
    ? { runningGag: value.runningGag }
    : {
        from: value.from,
        choice: value.choice,
        label: reactionLabelOf(value.choice),
        words: value.words,
      };
}

function yesCommandFor(
  run: RunKey,
  next: ReactionValue,
  fingerprint: string,
): readonly string[] {
  if (next.kind === "running-gag")
    return [
      "meme",
      "reaction",
      run.text,
      "--running-gag",
      next.runningGag ? "on" : "off",
      "--yes",
      fingerprint,
    ];
  return [
    "meme",
    "reaction",
    run.text,
    "--from",
    next.from,
    "--as",
    next.choice,
    ...(next.words === null ? [] : ["--words", next.words]),
    "--yes",
    fingerprint,
  ];
}

export function reactionSummaryOf(next: ReactionValue): string {
  return next.kind === "running-gag"
    ? `running gag ${next.runningGag ? "on" : "off"}`
    : `${next.from} Reaction ${reactionLabelOf(next.choice)}`;
}

type ReadyReactionPlan = {
  readonly ok: true;
  readonly run: RunKey;
  readonly artifact: MemeImageRecord;
  readonly slot: ReactionSlot;
  readonly current: ReactionValue | null;
  readonly next: ReactionValue;
  readonly fingerprint: string;
  readonly privateFolder: string;
};

export type ReactionPlanCause =
  | "DOMAIN_REACTION_INVALID"
  | "DOMAIN_RUN_KEY_INVALID"
  | "DOMAIN_RUN_UNKNOWN"
  | "DOMAIN_STATE_UNREADABLE"
  | "DOMAIN_ARTIFACT_NOT_FINAL"
  | "DOMAIN_REACTION_FOLDER";

export function resolveReactionPlan(
  wiring: Wiring,
  catalogue: Catalogue,
  input: ReactionInput,
): ReadyReactionPlan | CauseRefused<ReactionPlanCause> {
  const flags = parseReactionFlags(input);
  if (!flags.ok) return flags;
  const setting = wiring.privateFolder();
  if (setting.status !== "set") return privateFolderSettingRefusal(setting);
  const where = join(wiring.stateRoot, "settings.json");
  const block = reactionFolderBlock(setting.path);
  if (block !== null) return folderBlockRefusal(block, where);
  const meme = findReactionMeme(catalogue, input.run);
  if (!meme.ok) return meme;
  const currentRead = readReactionSlot({
    privateFolder: setting.path,
    artifact: meme.artifact.key,
    imageSha256: meme.artifact.imageSha256,
    slot: flags.value.slot,
  });
  if (
    currentRead.status === "no-private-folder" ||
    currentRead.status === "folder-missing" ||
    currentRead.status === "not-readable"
  )
    return reactionFolderRefusal(currentRead, where);
  const current =
    currentRead.status === "found"
      ? reactionValueOf(currentRead.reaction)
      : null;
  const fingerprint = reactionPlanSha256Of({
    privateFolder: currentRead.realPrivateFolder,
    artifact: meme.artifact.key,
    imageSha256: meme.artifact.imageSha256,
    current,
    next: flags.value.next,
  });
  return {
    ok: true,
    run: meme.run,
    artifact: meme.artifact,
    slot: flags.value.slot,
    current,
    next: flags.value.next,
    fingerprint,
    privateFolder: currentRead.realPrivateFolder,
  };
}

export function memeReactionPlan(wiring: Wiring, catalogue: Catalogue) {
  return command({
    identity: planIdentity,
    route: ["meme", "reaction", "plan"],
    summary:
      "Show the Plan for recording a Reaction or running gag on a final meme: what is recorded now, what would be recorded, and the fingerprint that says yes. Changes nothing.",
    input: {
      ...emptyInput,
      arguments: [runArgument],
      options: reactionPlanFlags,
    },
    capabilities: {},
    stations: [
      unchangedStation(planIdentity, "The Reaction Plan was made."),
      reactionRefusedStation(planIdentity),
      memeRunStation(planIdentity),
      runUnknownStation(planIdentity),
      runRecordStation(planIdentity),
      reactionNotFinalStation(planIdentity),
      stateUnreadableStation(planIdentity),
      reactionFolderStation(planIdentity),
    ],
    run: async (input, context) => {
      const parsedRun = memeRunFrom(input.run);
      if (parsedRun.ok) {
        const removal = await runRemoveRefusal(
          catalogue,
          parsedRun.run,
          `Meme Run ${parsedRun.run.text}`,
        );
        if (removal !== null)
          return context.result(
            { commandIdentity: planIdentity, causeCode: removal.causeCode },
            {
              message: removal.message,
              data: null,
              effects: unchangedEffects,
            },
          );
      }
      const prepared = resolveReactionPlan(wiring, catalogue, input);
      if (!prepared.ok)
        return context.result(
          { commandIdentity: planIdentity, causeCode: prepared.causeCode },
          { message: prepared.message, data: null, effects: unchangedEffects },
        );
      const { run, artifact, current, next, fingerprint, privateFolder } =
        prepared;
      const yesCommand = yesCommandFor(run, next, fingerprint);
      return context.result(
        {
          commandIdentity: planIdentity,
          causeCode: "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
        },
        {
          message: `Plan: record ${reactionSummaryOf(next)} for ${run.text} in the private folder ${privateFolder}. Run the yesCommand to save it; nothing was recorded.`,
          data: {
            run: run.text,
            artifact: artifact.key.text,
            imageSha256: artifact.imageSha256,
            current: reactionViewOf(current),
            next: reactionViewOf(next),
            privateFolder,
            fingerprint,
            yesCommand,
          },
          effects: unchangedEffects,
        },
      );
    },
  });
}
