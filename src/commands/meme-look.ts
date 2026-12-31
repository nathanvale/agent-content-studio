import { command, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import { ArtifactKey } from "../artifact/rules.ts";
import type { RunKey } from "../artifact/rules.ts";
import { memeRunsFromNames, parseMemeRun } from "../artifact/run-numbers.ts";
import type { FoundMemeRun } from "../artifact/run-numbers.ts";
import type { MemeImageRecord } from "../catalogue/artifact-record.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import type { LeftRunRecord } from "../catalogue/run-record.ts";
import type { ImageLook } from "../shared/ports.ts";
import { formatCostCents } from "../spending/rules.ts";
import { memeImageBytes } from "./meme-final.ts";
import { memeRunFrom, runArgument } from "./meme-flags.ts";
import {
  activeRemovePlanFor,
  formatRemoveCommand,
  removeYesCommand,
} from "./meme-remove-text.ts";
import {
  artifactState,
  findRun,
  listMemeRunNames,
  runMatchesStudio,
  stateWords,
  studioState,
  notMemeRunText,
} from "./meme-state.ts";
import {
  imageStudioStation,
  memeRunStation,
  runRecordStation,
  runUnknownStation,
} from "./meme-stations.ts";
import { adapterFor, stepResult } from "./preflight.ts";
import {
  stateUnreadableStation,
  stepStation,
  unchangedStation,
} from "./stations.ts";
import type { Wiring } from "./wiring.ts";

const identity = "agent-content-studio.meme-look";

type TryEntry =
  | {
      readonly number: number;
      readonly run: string;
      readonly saved: "preview" | "final";
      readonly image: string;
    }
  | {
      readonly number: number;
      readonly run: string;
      readonly saved: "none" | "removed" | "unreadable";
      readonly image: null;
    };

function tryEntryFor(catalogue: Catalogue, entry: FoundMemeRun): TryEntry {
  const { number, run, hasSavedPicture } = entry;
  const unreadable: TryEntry = {
    number,
    run: run.text,
    saved: "unreadable",
    image: null,
  };
  const foundRun = catalogue.run(run);
  if (foundRun.kind !== "found" || foundRun.value.kind === "infographic")
    return unreadable;
  if (foundRun.value.kind === "left")
    return { number, run: run.text, saved: "removed", image: null };
  const artKey = ArtifactKey.forRun(run);
  const foundArtifact = catalogue.artifact(artKey);
  if (foundArtifact.kind === "unreadable") return unreadable;
  if (foundArtifact.kind === "missing")
    return hasSavedPicture
      ? unreadable
      : { number, run: run.text, saved: "none", image: null };
  if (foundArtifact.value.kind !== "meme-image") return unreadable;
  const bytes = memeImageBytes(catalogue, foundArtifact.value);
  if (!bytes.ok) return unreadable;
  return {
    number,
    run: run.text,
    saved: foundArtifact.value.stage,
    image: catalogue.imagePath(artKey, foundArtifact.value.stage),
  };
}

function ownTryEntryFor(
  catalogue: Catalogue,
  entry: FoundMemeRun,
  artifact: MemeImageRecord | null,
  isLeft: boolean,
): TryEntry {
  const { number, run, hasSavedPicture } = entry;
  if (isLeft) return { number, run: run.text, saved: "removed", image: null };
  if (artifact !== null)
    return {
      number,
      run: run.text,
      saved: artifact.stage,
      image: catalogue.imagePath(artifact.key, artifact.stage),
    };
  return {
    number,
    run: run.text,
    saved: hasSavedPicture ? "unreadable" : "none",
    image: null,
  };
}

function triesFromNames(
  catalogue: Catalogue,
  asked: {
    readonly meme: RunKey;
    readonly run: RunKey;
    readonly artifact: MemeImageRecord | null;
    readonly isLeft: boolean;
  },
  listed: {
    readonly runs: readonly string[];
    readonly artifacts: readonly string[];
  },
): readonly TryEntry[] {
  const discovered = memeRunsFromNames(
    asked.meme,
    [...listed.runs, `${asked.run.text}.json`],
    listed.artifacts,
  );
  return discovered.map((entry) =>
    entry.run.text === asked.run.text
      ? ownTryEntryFor(catalogue, entry, asked.artifact, asked.isLeft)
      : tryEntryFor(catalogue, entry),
  );
}

function leftLookPayload(record: LeftRunRecord) {
  const { spending } = record;
  const message =
    spending === undefined
      ? `Run ${record.run.text} was removed.`
      : `Run ${record.run.text} was removed (${spending.day}, ${formatCostCents(spending.cost)}, ${spending.ending}).`;
  return {
    message,
    state: {
      state: "removed" as const,
      artifact: null,
      stage: null,
      image: null,
      cost:
        spending === undefined
          ? null
          : { kind: "recorded" as const, usCents: spending.cost / 10_000 },
      cause: null,
      ...(spending === undefined
        ? {}
        : { day: spending.day, ending: spending.ending }),
    },
  };
}

function savedLookMessage(
  run: RunKey,
  stage: MemeImageRecord["stage"],
  artifact: MemeImageRecord,
): string {
  const estimateNote =
    artifact.provenance.kind === "drawn" &&
    artifact.provenance.costFrom === "estimate"
      ? ` It cost about ${String(artifact.provenance.costUsCents)} US cents.`
      : "";
  return `Run ${run.text} is done, and its picture is ${stage}.${estimateNote}`;
}

function notFoundCause(
  found: Exclude<ReturnType<typeof findRun>, { readonly kind: "found" }>,
  run: RunKey,
) {
  switch (found.kind) {
    case "unreadable":
      return {
        causeCode: "DOMAIN_STATE_UNREADABLE",
        message: found.reason,
      } as const;
    case "infographic":
      return {
        causeCode: "DOMAIN_RUN_USED",
        message: notMemeRunText(run),
      } as const;
    case "missing":
      return {
        causeCode: "DOMAIN_RUN_UNKNOWN",
        message: `No meme Run ${run.text} is in user state.`,
      } as const;
    default: {
      const unhandled: never = found;
      return unhandled;
    }
  }
}

export function memeLook(wiring: Wiring, catalogue: Catalogue) {
  return command({
    identity,
    route: ["meme", "look"],
    summary:
      "Look up one meme Run by its key: its state, its cost, where its picture is, and any cause with its repair. Changes nothing.",
    input: { ...emptyInput, arguments: [runArgument] },
    capabilities: {},
    stations: [
      unchangedStation(identity, "The Run was found and its state read."),
      memeRunStation(identity),
      runUnknownStation(identity),
      runRecordStation(identity),
      stateUnreadableStation(identity),
      imageStudioStation(identity),
      stepStation(identity),
    ],
    run: async (input, context) => {
      const refuse = (
        causeCode:
          | "DOMAIN_RUN_KEY_INVALID"
          | "DOMAIN_RUN_UNKNOWN"
          | "DOMAIN_RUN_USED"
          | "DOMAIN_STATE_UNREADABLE"
          | "DOMAIN_ADAPTER_MISSING"
          | "DOMAIN_STEP_FAILED",
        message: string,
      ) =>
        context.result(
          { commandIdentity: identity, causeCode },
          { message, data: null, effects: unchangedEffects },
        );
      const parsed = memeRunFrom(input.run);
      if (!parsed.ok) return refuse(parsed.causeCode, parsed.message);
      const { run } = parsed;
      const parsedTry = parseMemeRun(run);
      const listed = await listMemeRunNames(catalogue);
      if (!listed.ok) return refuse(listed.causeCode, listed.message);
      const found = findRun(catalogue, run);
      if (found.kind !== "found") {
        const { causeCode, message } = notFoundCause(found, run);
        return refuse(causeCode, message);
      }
      const { record, artifact } = found;
      const tries = triesFromNames(
        catalogue,
        { meme: parsedTry.meme, run, artifact, isLeft: record.kind === "left" },
        listed,
      );
      const looked = (
        message: string,
        askedBy: string,
        state:
          | ReturnType<typeof artifactState>
          | ReturnType<typeof studioState>
          | ReturnType<typeof leftLookPayload>["state"]
          | {
              readonly state: "removing";
              readonly artifact: null;
              readonly stage: null;
              readonly image: null;
              readonly cost: null;
              readonly cause: null;
              readonly finishCommand: readonly string[];
            },
      ) =>
        context.result(
          {
            commandIdentity: identity,
            causeCode: "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
          },
          {
            message,
            data: {
              run: input.run,
              askedBy,
              ...state,
              meme: parsedTry.meme.text,
              number: parsedTry.number,
              tries,
            },
            effects: unchangedEffects,
          },
        );
      if (record.kind === "left") {
        const leftView = leftLookPayload(record);
        return looked(leftView.message, record.askedBy, leftView.state);
      }
      const mark = await activeRemovePlanFor(catalogue, run);
      if (!mark.ok) return refuse(mark.causeCode, mark.message);
      if (mark.mark !== null) {
        return looked(
          `Run ${run.text} is being removed. Finish it with: ${formatRemoveCommand(mark.mark)}`,
          record.askedBy,
          {
            state: "removing",
            artifact: null,
            stage: null,
            image: null,
            cost: null,
            cause: null,
            finishCommand: removeYesCommand(
              mark.mark.target,
              mark.mark.onlyThisTry,
              mark.mark.yes,
            ),
          },
        );
      }
      if (artifact !== null) {
        const bytes = memeImageBytes(catalogue, artifact);
        if (!bytes.ok) return refuse(bytes.causeCode, bytes.message);
        const saved = artifactState(catalogue, artifact);
        return looked(
          savedLookMessage(run, saved.stage, artifact),
          record.askedBy,
          saved,
        );
      }
      const studio = adapterFor(wiring.ports.imageStudio, "image Studio");
      if (!studio.ok) return refuse(studio.causeCode, studio.message);
      if (!runMatchesStudio(record, studio.port))
        return refuse(
          "DOMAIN_RUN_USED",
          record.imageStudio.kind === "hand-in"
            ? `Run ${run.text} is for a handed-in picture, not the wired image Studio.`
            : `Run ${run.text} is for image Studio ${record.imageStudio.studio}, not the wired Adapter.`,
        );
      const answer = await stepResult(async () => {
        const result: ImageLook = await studio.port.look(run);
        return result;
      });
      if (!answer.ok) return refuse(answer.causeCode, answer.message);
      const words = stateWords(run, answer.value);
      return looked(
        words.message,
        record.askedBy,
        studioState(answer.value, words),
      );
    },
  });
}
