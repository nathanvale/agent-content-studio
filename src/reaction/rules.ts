import { ArtifactKey } from "../artifact/rules.ts";
import { sha256Of } from "../keep/rules.ts";
import { fieldOf, plainTextOf, unknownFieldOf } from "../lens/rules.ts";
import type { Lens, LensEntry } from "../lens/rules.ts";
import { sha256TextOf } from "../pack/rules.ts";
import type { PackReference } from "../pack/rules.ts";

export const reactionWordsLimit = 200;
const reactionMinimumCount = 5;
const reactionWordsShownLimit = 10;

export const reactionChoices = ["loved", "liked", "fell-flat"] as const;
type ReactionChoice = (typeof reactionChoices)[number];

export const reactionFromValues = ["sender", "recipient"] as const;
type ReactionFrom = (typeof reactionFromValues)[number];

export type ReactionSlot = ReactionFrom | "running-gag";

const reactionLabels: Readonly<Record<ReactionChoice, string>> = {
  loved: "🏆 loved it",
  liked: "👍 liked it",
  "fell-flat": "👎 fell flat",
};

export function reactionLabelOf(choice: ReactionChoice): string {
  return reactionLabels[choice];
}

export function reactionChoiceOf(value: unknown): ReactionChoice | undefined {
  return reactionChoices.find((entry) => entry === value);
}

export function reactionFromOf(value: unknown): ReactionFrom | undefined {
  return reactionFromValues.find((entry) => entry === value);
}

type PersonReaction = {
  readonly kind: "person";
  readonly version: 1;
  readonly artifact: ArtifactKey;
  readonly imageSha256: string;
  readonly from: ReactionFrom;
  readonly choice: ReactionChoice;
  readonly words: string | null;
};

type RunningGagReaction = {
  readonly kind: "running-gag";
  readonly version: 1;
  readonly artifact: ArtifactKey;
  readonly imageSha256: string;
  readonly runningGag: boolean;
};

export type Reaction = PersonReaction | RunningGagReaction;

export type ReactionValue =
  | {
      readonly kind: "person";
      readonly from: ReactionFrom;
      readonly choice: ReactionChoice;
      readonly words: string | null;
    }
  | {
      readonly kind: "running-gag";
      readonly runningGag: boolean;
    };

type ReactionCounts = {
  readonly loved: string;
  readonly liked: string;
  readonly fellFlat: string;
};

type LensReactionCounts = {
  readonly pack: PackReference;
  readonly slot: "delivery" | "trick";
  readonly total: number;
  readonly counts: ReactionCounts;
};

type ReactionWordsEntry = {
  readonly artifact: string;
  readonly run: string;
  readonly choice: ReactionChoice;
  readonly label: string;
  readonly words: string;
  readonly caption: string;
};

type ReactionPart =
  | {
      readonly status: "too-early";
      readonly count: number;
      readonly needed: 5;
      readonly summary: string;
    }
  | {
      readonly status: "ready";
      readonly total: number;
      readonly overall: ReactionCounts;
      readonly byLens: readonly LensReactionCounts[];
      readonly words: readonly ReactionWordsEntry[];
    };

export type ReactionIssue = {
  readonly path: string;
  readonly reason: string;
};

export type BriefReactions =
  | {
      readonly status: "no-private-folder";
      readonly path: string;
      readonly repair: string;
    }
  | {
      readonly status: "setting-unusable";
      readonly path: string;
      readonly cause: string;
      readonly repair: string;
    }
  | { readonly status: "folder-missing"; readonly path: string }
  | {
      readonly status: "not-readable";
      readonly path: string;
      readonly reason: string;
    }
  | {
      readonly status: "read";
      readonly recipient: ReactionPart;
      readonly sender: ReactionPart;
      readonly waiting: readonly {
        readonly run: string;
        readonly caption: string;
      }[];
      readonly runningGags: readonly {
        readonly run: string;
        readonly caption: string;
      }[];
      readonly unreadable: readonly ReactionIssue[];
      readonly unexpected: readonly ReactionIssue[];
    };

const personFields = [
  "version",
  "artifact",
  "imageSha256",
  "from",
  "choice",
  "words",
];

const runningGagFields = ["version", "artifact", "imageSha256", "runningGag"];

function parseWordsValue(
  raw: unknown,
):
  | { readonly ok: true; readonly value: string | null }
  | { readonly ok: false; readonly reason: string } {
  if (raw === null) return { ok: true, value: null };
  const text = plainTextOf(raw, reactionWordsLimit);
  if (text === undefined)
    return {
      ok: false,
      reason: `words must be null or 1 to ${String(reactionWordsLimit)} characters on one line with no control characters`,
    };
  return { ok: true, value: text };
}

export function parseReactionWords(
  raw: string | undefined,
):
  | { readonly ok: true; readonly value: string | null }
  | { readonly ok: false; readonly message: string } {
  if (raw === undefined) return { ok: true, value: null };
  const text = plainTextOf(raw, reactionWordsLimit);
  if (text === undefined)
    return {
      ok: false,
      message: `--words must be 1 to ${String(reactionWordsLimit)} characters on one line with no control characters. Pass --words with a short one-line description.`,
    };
  return { ok: true, value: text };
}

function parseRunningGagBody(
  raw: unknown,
  artifact: ArtifactKey,
  imageSha256: string,
):
  | { readonly ok: true; readonly value: RunningGagReaction }
  | { readonly ok: false; readonly reason: string } {
  if (unknownFieldOf(raw, runningGagFields) !== undefined)
    return { ok: false, reason: "Reaction file has an unknown field" };
  const runningGag = fieldOf(raw, "runningGag");
  if (typeof runningGag !== "boolean")
    return { ok: false, reason: "Reaction file runningGag must be a boolean" };
  return {
    ok: true,
    value: {
      kind: "running-gag",
      version: 1,
      artifact,
      imageSha256,
      runningGag,
    },
  };
}

function parsePersonBody(
  raw: unknown,
  artifact: ArtifactKey,
  imageSha256: string,
  slot: ReactionFrom,
):
  | { readonly ok: true; readonly value: PersonReaction }
  | { readonly ok: false; readonly reason: string } {
  if (unknownFieldOf(raw, personFields) !== undefined)
    return { ok: false, reason: "Reaction file has an unknown field" };
  const from = reactionFromOf(fieldOf(raw, "from"));
  if (from === undefined || from !== slot)
    return { ok: false, reason: `Reaction file from must be ${slot}` };
  const choice = reactionChoiceOf(fieldOf(raw, "choice"));
  if (choice === undefined)
    return {
      ok: false,
      reason: `Reaction file choice must be one of ${reactionChoices.join(", ")}`,
    };
  const words = parseWordsValue(fieldOf(raw, "words"));
  if (!words.ok) return words;
  return {
    ok: true,
    value: {
      kind: "person",
      version: 1,
      artifact,
      imageSha256,
      from,
      choice,
      words: words.value,
    },
  };
}

export function parseReaction(
  raw: unknown,
  slot: ReactionSlot,
):
  | { readonly ok: true; readonly value: Reaction }
  | { readonly ok: false; readonly reason: string } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return { ok: false, reason: "Reaction file is not a JSON object" };
  if (fieldOf(raw, "version") !== 1)
    return { ok: false, reason: "Reaction file version must be 1" };
  const rawArtifact = fieldOf(raw, "artifact");
  const artifact = ArtifactKey.parse(
    typeof rawArtifact === "string" ? rawArtifact : "",
  );
  if (!artifact.ok)
    return { ok: false, reason: "Reaction file has an invalid Artifact key" };
  const imageSha256 = sha256TextOf(fieldOf(raw, "imageSha256"));
  if (imageSha256 === undefined)
    return { ok: false, reason: "Reaction file has an invalid imageSha256" };
  return slot === "running-gag"
    ? parseRunningGagBody(raw, artifact.value, imageSha256)
    : parsePersonBody(raw, artifact.value, imageSha256, slot);
}

export function reactionToJson(reaction: Reaction): unknown {
  if (reaction.kind === "running-gag") {
    return {
      version: reaction.version,
      artifact: reaction.artifact.text,
      imageSha256: reaction.imageSha256,
      runningGag: reaction.runningGag,
    };
  }
  return {
    version: reaction.version,
    artifact: reaction.artifact.text,
    imageSha256: reaction.imageSha256,
    from: reaction.from,
    choice: reaction.choice,
    words: reaction.words,
  };
}

export function reactionValueOf(reaction: Reaction): ReactionValue {
  return reaction.kind === "running-gag"
    ? { kind: "running-gag", runningGag: reaction.runningGag }
    : {
        kind: "person",
        from: reaction.from,
        choice: reaction.choice,
        words: reaction.words,
      };
}

export function reactionPlanSha256Of(input: {
  readonly privateFolder: string;
  readonly artifact: ArtifactKey;
  readonly imageSha256: string;
  readonly current: ReactionValue | null;
  readonly next: ReactionValue;
}): string {
  const payload = JSON.stringify({
    privateFolder: input.privateFolder,
    artifact: input.artifact.text,
    imageSha256: input.imageSha256,
    current: input.current,
    next: input.next,
  });
  return sha256Of(new TextEncoder().encode(payload));
}

function countsFor(choices: readonly ReactionChoice[]): ReactionCounts {
  const total = choices.length;
  let loved = 0;
  let liked = 0;
  let fellFlat = 0;
  for (const choice of choices) {
    if (choice === "loved") loved += 1;
    else if (choice === "liked") liked += 1;
    else fellFlat += 1;
  }
  return {
    loved: `${String(loved)} of ${String(total)}`,
    liked: `${String(liked)} of ${String(total)}`,
    fellFlat: `${String(fellFlat)} of ${String(total)}`,
  };
}

function byMemeDesc(left: BriefMemeFact, right: BriefMemeFact): number {
  if (left.meme !== right.meme) return left.meme < right.meme ? 1 : -1;
  if (left.tryNumber !== right.tryNumber)
    return right.tryNumber - left.tryNumber;
  return left.artifact.text < right.artifact.text
    ? 1
    : left.artifact.text > right.artifact.text
      ? -1
      : 0;
}

export type BriefMemeFact = {
  readonly artifact: ArtifactKey;
  readonly run: string;
  readonly meme: string;
  readonly tryNumber: number;
  readonly caption: string;
  readonly packs: readonly PackReference[];
};

function partFor(
  from: ReactionFrom,
  reactions: readonly PersonReaction[],
  memeByArtifact: ReadonlyMap<string, BriefMemeFact>,
  lenses: readonly LensEntry<Lens>[],
): ReactionPart {
  const entries = reactions.filter((entry) => entry.from === from);
  if (entries.length < reactionMinimumCount)
    return {
      status: "too-early",
      count: entries.length,
      needed: reactionMinimumCount,
      summary: `${String(entries.length)} so far; too early to tell`,
    };
  const overall = countsFor(entries.map((entry) => entry.choice));
  const byLens: LensReactionCounts[] = lenses.map((lensEntry) => {
    const matched = entries.filter((entry) =>
      memeByArtifact.get(entry.artifact.text)?.packs.includes(lensEntry.pack),
    );
    return {
      pack: lensEntry.pack,
      slot: lensEntry.lens.slot,
      total: matched.length,
      counts: countsFor(matched.map((entry) => entry.choice)),
    };
  });
  const words: ReactionWordsEntry[] = entries
    .flatMap((entry) =>
      entry.words === null ? [] : [{ ...entry, words: entry.words }],
    )
    .toSorted((left, right) => {
      const leftMeme = memeByArtifact.get(left.artifact.text);
      const rightMeme = memeByArtifact.get(right.artifact.text);
      if (leftMeme !== undefined && rightMeme !== undefined)
        return byMemeDesc(leftMeme, rightMeme);
      return left.artifact.text < right.artifact.text
        ? 1
        : left.artifact.text > right.artifact.text
          ? -1
          : 0;
    })
    .slice(0, reactionWordsShownLimit)
    .map((entry) => {
      const meme = memeByArtifact.get(entry.artifact.text);
      return {
        artifact: entry.artifact.text,
        run: meme?.run ?? entry.artifact.text.slice(4),
        choice: entry.choice,
        label: reactionLabelOf(entry.choice),
        words: entry.words,
        caption: meme?.caption ?? "",
      };
    });
  return {
    status: "ready",
    total: entries.length,
    overall,
    byLens,
    words,
  };
}

export function reactionCountsFor(input: {
  readonly memes: readonly BriefMemeFact[];
  readonly reactions: readonly Reaction[];
  readonly lenses: readonly LensEntry<Lens>[];
  readonly unreadable: readonly ReactionIssue[];
  readonly unexpected: readonly ReactionIssue[];
  readonly unreadableRecipientArtifacts: ReadonlySet<string>;
}): Extract<BriefReactions, { readonly status: "read" }> {
  const memeByArtifact = new Map<string, BriefMemeFact>();
  for (const meme of input.memes) memeByArtifact.set(meme.artifact.text, meme);

  const personReactions: PersonReaction[] = [];
  const recipientArtifacts = new Set<string>();
  const runningGagArtifacts = new Set<string>();

  for (const reaction of input.reactions) {
    if (!memeByArtifact.has(reaction.artifact.text)) continue;
    if (reaction.kind === "person") {
      personReactions.push(reaction);
      if (reaction.from === "recipient")
        recipientArtifacts.add(reaction.artifact.text);
    } else if (reaction.runningGag) {
      runningGagArtifacts.add(reaction.artifact.text);
    }
  }

  const sortedMemes = [...input.memes].toSorted(byMemeDesc);

  const waiting = sortedMemes
    .filter(
      (meme) =>
        !recipientArtifacts.has(meme.artifact.text) &&
        !input.unreadableRecipientArtifacts.has(meme.artifact.text),
    )
    .map((meme) => ({ run: meme.run, caption: meme.caption }));

  const runningGags = sortedMemes
    .filter((meme) => runningGagArtifacts.has(meme.artifact.text))
    .map((meme) => ({ run: meme.run, caption: meme.caption }));

  return {
    status: "read",
    recipient: partFor(
      "recipient",
      personReactions,
      memeByArtifact,
      input.lenses,
    ),
    sender: partFor("sender", personReactions, memeByArtifact, input.lenses),
    waiting,
    runningGags,
    unreadable: input.unreadable,
    unexpected: input.unexpected,
  };
}
