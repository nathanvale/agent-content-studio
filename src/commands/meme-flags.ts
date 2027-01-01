import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { RunKey } from "../artifact/rules.ts";
import { readConcept } from "../catalogue/source.ts";
import {
  imageSourceTypeOf,
  imageSourceTypes,
  parseMadeFrom,
  runLabel,
} from "../concept/rules.ts";
import type { Concept, ImageRunStudio } from "../concept/rules.ts";
import type { ImageStudioPort } from "../shared/ports.ts";
import type { CauseRefused } from "./preflight.ts";

const fileText = {
  kind: "string",
  minLength: 1,
  maxLength: 4096,
  choices: null,
  pattern: null,
} as const;

export const runText = { ...fileText, maxLength: 64 } as const;

const planConceptFlag = {
  name: "--concept",
  aliases: [],
  summary:
    'One to three Concept files (repeatable; with 2 or 3, at least one needs "new": true): JSON with a caption, a scene (what the picture shows), a size, and optionally items, joke (a Lens needs it), answers (cover or topper of a picture), new (true), and why it is funny (kept and never sent).',
  required: true,
  repeatable: true,
  value: fileText,
} as const;

const conceptFlag = {
  name: "--concept",
  aliases: [],
  summary:
    "The Concept file: JSON with a caption, a scene (what the picture shows), a size, and optionally items, joke (a Lens needs it), answers (cover or topper of a picture) and why it is funny (kept and never sent). Needed unless --give-up is given.",
  required: false,
  repeatable: false,
  value: fileText,
} as const;

const memeRunFlag = {
  name: "--run",
  aliases: [],
  summary: "The Run key that meme make plan gave.",
  required: true,
  repeatable: false,
  value: runText,
} as const;

const yesFlag = {
  name: "--yes",
  aliases: [],
  summary:
    "Your yes: the fingerprint that meme make plan gave for this exact request. Needed unless --give-up is given.",
  required: false,
  repeatable: false,
  value: { ...fileText, maxLength: 64 },
} as const;

const giveUpFlag = {
  name: "--give-up",
  aliases: [],
  summary:
    "Give up on an earlier meme make that never finished, so the meme can be removed. Asks for no picture, spends nothing and deletes nothing. Takes only --run.",
  required: false,
  repeatable: false,
  value: null,
} as const;

export const promoteEndingFlag = {
  ...giveUpFlag,
  summary:
    "Give up on approving a meme when its upload never finished, so the meme can be removed. Uploads nothing and deletes nothing.",
} as const;

export const promotePlanFlag = {
  name: "--yes",
  aliases: [],
  summary:
    "Your yes for approving a meme: the Keep copy fingerprint that artifact promote plan gave. Refused on audio.",
  required: false,
  repeatable: false,
  value: { ...fileText, maxLength: 64 },
} as const;

export const askedByFlag = {
  name: "--asked-by",
  aliases: [],
  summary:
    "A short label for the person who asked, not the agent: 1 to 32 lower-case letters, digits or dashes (default me, or the label this Run already has). It is recorded, never sent to the Studio, and gives nobody access.",
  required: false,
  repeatable: false,
  value: { ...fileText, maxLength: 32, pattern: runLabel },
} as const;

const madeWithFlag = {
  name: "--made-with",
  aliases: [],
  summary:
    'What made a handed-in picture, 1 to 80 characters on one line with no control characters, such as "a drawing app". Required for handed-in pictures; refused for drawing image Studios.',
  required: false,
  repeatable: false,
  value: { ...fileText, maxLength: 80 },
} as const;

const sourceTypeFlag = {
  name: "--source-type",
  aliases: [],
  summary:
    "The IPTC digital source type code for a handed-in picture. Required for handed-in pictures; refused for drawing image Studios.",
  required: false,
  repeatable: false,
  value: {
    kind: "string",
    minLength: 1,
    maxLength: 64,
    choices: [...imageSourceTypes],
    pattern: null,
  },
} as const;

const archetypeFlag = {
  name: "--archetype",
  aliases: [],
  summary:
    "Built-in Archetype name to compose Lenses, style and items from (repeatable; not name@version). Leave out to use the default-archetype Setting when set; otherwise no style or Lens.",
  required: false,
  repeatable: true,
  value: { ...fileText, maxLength: 64 },
} as const;

export const briefArchetypeFlag = {
  name: "--archetype",
  aliases: [],
  summary:
    "Built-in Archetype name to include in the Joke brief (repeatable; at least one must hold a delivery Lens).",
  required: true,
  repeatable: true,
  value: { ...fileText, maxLength: 64 },
} as const;

const tryAgainFlag = {
  name: "--try-again",
  aliases: [],
  summary:
    "Run key of any try of an existing meme to plan a new try for (takes one --concept).",
  required: false,
  repeatable: false,
  value: runText,
} as const;

export const memePlanFlags = [
  planConceptFlag,
  archetypeFlag,
  madeWithFlag,
  sourceTypeFlag,
  tryAgainFlag,
] as const;

export const memeMakeFlags = [
  conceptFlag,
  archetypeFlag,
  memeRunFlag,
  yesFlag,
  askedByFlag,
  madeWithFlag,
  sourceTypeFlag,
  giveUpFlag,
] as const;

export const memeMakeConstraints = memeMakeFlags.flatMap(({ name }) =>
  name === "--run" || name === "--give-up"
    ? []
    : [{ kind: "exclusive" as const, members: ["--give-up", name] }],
);

export const promoteConstraints = ["--yes", "--timeout"].map((name) => ({
  kind: "exclusive" as const,
  members: ["--give-up", name],
}));

export const runArgument = {
  name: "run",
  summary: "The Run key that meme make plan gave.",
  required: true,
  value: runText,
} as const;

type ConceptFound =
  | {
      readonly ok: true;
      readonly run: RunKey;
      readonly concept: Concept;
      readonly conceptBytes: Uint8Array;
    }
  | CauseRefused<"DOMAIN_RUN_KEY_INVALID" | "DOMAIN_CONCEPT_UNREADABLE">;

export function memeRunFrom(
  raw: string,
):
  | { readonly ok: true; readonly run: RunKey }
  | CauseRefused<"DOMAIN_RUN_KEY_INVALID"> {
  const run = RunKey.parse(raw);
  return run.ok
    ? { ok: true, run: run.value }
    : {
        ok: false,
        causeCode: "DOMAIN_RUN_KEY_INVALID",
        message: `${run.cause}. Use the Run key that meme make plan gave.`,
      };
}

export function conceptRealPath(
  conceptPath: string,
  workingFolder: string,
  number: number,
):
  | { readonly ok: true; readonly path: string }
  | CauseRefused<"DOMAIN_CONCEPT_UNREADABLE"> {
  try {
    return {
      ok: true,
      path: realpathSync(resolve(workingFolder, conceptPath)),
    };
  } catch (error) {
    const code: unknown = Reflect.get(Object(error), "code");
    const detail =
      code === "ENOENT" || code === "ENOTDIR"
        ? `No Concept file at ${conceptPath}. Pass --concept with the path of an existing JSON file.`
        : typeof code === "string"
          ? `The Concept ${conceptPath} cannot be read (${code}). Check the path and its disk, or pass --concept with another file.`
          : `The Concept ${conceptPath} cannot be read. Check the path and its disk, or pass --concept with another file.`;
    return {
      ok: false,
      causeCode: "DOMAIN_CONCEPT_UNREADABLE",
      message: `Choice ${String(number)} (${conceptPath}): ${detail}`,
    };
  }
}

export function conceptFrom(
  rawRun: string | RunKey,
  conceptPath: string,
  folder: string,
): ConceptFound {
  const run =
    typeof rawRun === "string"
      ? memeRunFrom(rawRun)
      : { ok: true as const, run: rawRun };
  if (!run.ok) return run;
  const read = readConcept(conceptPath, folder);
  if (!read.ok)
    return {
      ok: false,
      causeCode: "DOMAIN_CONCEPT_UNREADABLE",
      message: `${read.cause}. ${read.repair}`,
    };
  return {
    ok: true,
    run: run.run,
    concept: read.value.concept,
    conceptBytes: read.value.bytes,
  };
}

export function resolveImageRunStudio(
  studio: ImageStudioPort,
  flags: {
    readonly madeWith: string | undefined;
    readonly sourceType: string | undefined;
  },
):
  | { readonly ok: true; readonly imageStudio: ImageRunStudio }
  | CauseRefused<"DOMAIN_HAND_IN_INVALID"> {
  if (studio.capabilities.kind === "draw") {
    if (flags.madeWith !== undefined || flags.sourceType !== undefined)
      return {
        ok: false,
        causeCode: "DOMAIN_HAND_IN_INVALID",
        message:
          "This command sent nothing to an image Studio and spent nothing: a drawing image Studio does not take --made-with or --source-type. Leave both flags out.",
      };
    return {
      ok: true,
      imageStudio: { kind: "studio", studio: studio.capabilities.studio },
    };
  }
  if (flags.madeWith === undefined || flags.sourceType === undefined)
    return {
      ok: false,
      causeCode: "DOMAIN_HAND_IN_INVALID",
      message:
        "A handed-in picture requires both --made-with and --source-type. Pass what made the picture and its IPTC digital source type.",
    };
  const madeWith = parseMadeFrom(flags.madeWith);
  if (!madeWith.ok)
    return {
      ok: false,
      causeCode: "DOMAIN_HAND_IN_INVALID",
      message: `${madeWith.cause}. ${madeWith.repair}`,
    };
  const digitalSourceType = imageSourceTypeOf(flags.sourceType);
  if (digitalSourceType === undefined)
    return {
      ok: false,
      causeCode: "DOMAIN_HAND_IN_INVALID",
      message: `Unknown --source-type ${JSON.stringify(flags.sourceType)}. Pass one of ${imageSourceTypes.join(", ")}.`,
    };
  return {
    ok: true,
    imageStudio: {
      kind: "hand-in",
      madeWith: madeWith.value,
      digitalSourceType,
    },
  };
}
