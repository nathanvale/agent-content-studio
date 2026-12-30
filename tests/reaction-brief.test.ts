import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  fieldIn,
  listIn,
  madeUpConcept,
  planMeme,
  promoteMeme,
  setTestSpendingCap,
  stringListIn,
} from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

function keysOf(value: unknown): readonly string[] {
  return typeof value === "object" && value !== null ? Object.keys(value) : [];
}

function itemAt<T>(items: readonly T[], index: number): T {
  const found = items[index];
  if (found === undefined)
    throw new Error(`Expected item at index ${String(index)}.`);
  return found;
}

const dryConceptBase = {
  scene: "A crab watches a tiny puddle on a wide beach.",
  size: "1024x1536",
  why: "Tiny puddle versus high hopes.",
  items: { characters: ["crab"] },
  joke: {
    claims: "The tide is low and hopes are high.",
    shows: "A crab staring at a tiny puddle on dry sand.",
    target: ["situation"],
    benign: "Only the tide is disappointing.",
  },
} as const;

async function makePromotedMeme(
  studio: ReturnType<typeof skeleton>,
  caption: string,
  archetypes: readonly string[] = ["dry-wit", "beach-ink"],
) {
  const extraFlags = archetypes.flatMap((name) => ["--archetype", name]);
  const concept =
    archetypes.length > 0
      ? {
          ...dryConceptBase,
          caption,
          ...(archetypes.includes("beach-ink")
            ? {}
            : { items: { characters: [], props: [], places: [] } }),
        }
      : { ...madeUpConcept, caption };
  await setTestSpendingCap(studio.stateRoot);
  const { run, yes } = await planMeme(studio, concept, extraFlags);
  expect((await studio.run(yes)).causeCode).toBe("SUCCESS_COMPLETED");
  const artifact = `art-${run}`;
  expect((await promoteMeme(studio, artifact)).causeCode).toBe(
    "SUCCESS_COMPLETED",
  );
  return { run, artifact, caption };
}

async function recordReaction(
  studio: ReturnType<typeof skeleton>,
  run: string,
  from: "sender" | "recipient",
  choice: "loved" | "liked" | "fell-flat",
  words?: string,
) {
  const plan = await studio.run([
    "meme",
    "reaction",
    "plan",
    run,
    "--from",
    from,
    "--as",
    choice,
    ...(words === undefined ? [] : ["--words", words]),
  ]);
  expect(plan.causeCode, plan.message).toBe("SUCCESS_UNCHANGED");
  const done = await studio.run(stringListIn(plan.data, "yesCommand"));
  expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
}

async function recordRunningGag(
  studio: ReturnType<typeof skeleton>,
  run: string,
  state: "on" | "off",
) {
  const plan = await studio.run([
    "meme",
    "reaction",
    "plan",
    run,
    "--running-gag",
    state,
  ]);
  expect(plan.causeCode, plan.message).toBe("SUCCESS_UNCHANGED");
  const done = await studio.run(stringListIn(plan.data, "yesCommand"));
  expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
}

type ModelChoice = "loved" | "liked" | "fell-flat";
type ModelEntry = {
  readonly choice: ModelChoice;
  readonly words: string | null;
};

function countModelChoices(entries: readonly ModelEntry[]) {
  const total = entries.length;
  let loved = 0;
  let liked = 0;
  let fellFlat = 0;
  for (const entry of entries) {
    if (entry.choice === "loved") loved += 1;
    else if (entry.choice === "liked") liked += 1;
    else fellFlat += 1;
  }
  return {
    loved: `${String(loved)} of ${String(total)}`,
    liked: `${String(liked)} of ${String(total)}`,
    fellFlat: `${String(fellFlat)} of ${String(total)}`,
  };
}

function summarizeModel(
  model: ReadonlyMap<string, ModelEntry>,
  dryWitArtifacts: ReadonlySet<string>,
) {
  const total = model.size;
  if (total < 5) return { status: "too-early", count: total };
  const allEntries = [...model.values()];
  const dryWitEntries = [...model.entries()]
    .filter(([artifact]) => dryWitArtifacts.has(artifact))
    .map(([, entry]) => entry);
  return {
    status: "ready",
    total,
    overall: countModelChoices(allEntries),
    byLens: [
      {
        pack: "dry-wit@1",
        slot: "delivery",
        total: dryWitEntries.length,
        counts: countModelChoices(dryWitEntries),
      },
    ],
  };
}

function expectedModelWords(
  model: ReadonlyMap<string, ModelEntry>,
  captionByArtifact: ReadonlyMap<string, string>,
) {
  return [...model.entries()]
    .filter(([, entry]) => entry.words !== null)
    .toSorted(([left], [right]) => (left < right ? 1 : left > right ? -1 : 0))
    .slice(0, 10)
    .map(([artifact, entry]) => ({
      artifact,
      choice: entry.choice,
      words: entry.words,
      caption: captionByArtifact.get(artifact),
    }));
}

async function applyModelStep(input: {
  readonly studio: ReturnType<typeof skeleton>;
  readonly memes: readonly {
    readonly run: string;
    readonly artifact: string;
  }[];
  readonly nextInt: (max: number) => number;
  readonly step: number;
  readonly senderModel: Map<string, ModelEntry>;
  readonly recipientModel: Map<string, ModelEntry>;
  readonly gagModel: Map<string, boolean>;
}): Promise<void> {
  const choices: readonly ModelChoice[] = ["loved", "liked", "fell-flat"];
  const meme = itemAt(input.memes, input.nextInt(input.memes.length));
  const action = input.nextInt(3);
  if (action === 2) {
    const on = input.nextInt(2) === 0;
    await recordRunningGag(input.studio, meme.run, on ? "on" : "off");
    input.gagModel.set(meme.artifact, on);
    return;
  }
  const from = action === 0 ? "sender" : "recipient";
  const choice = itemAt(choices, input.nextInt(choices.length));
  const words =
    input.nextInt(2) === 0 ? `${from}-word-${String(input.step)}` : undefined;
  await recordReaction(input.studio, meme.run, from, choice, words);
  const target = action === 0 ? input.senderModel : input.recipientModel;
  target.set(meme.artifact, { choice, words: words ?? null });
}

describe("meme brief reactions reporting", () => {
  test("C1 and C2: 4 says too early, 5 shows plain counts per part apart, waiting memes excluded from counts, running gags always listed", async () => {
    const privateFolder = testFolder("acs-react-c12-");
    const studio = skeleton({ privateFolder });
    const memes = [];
    for (let index = 1; index <= 6; index += 1) {
      memes.push(
        await makePromotedMeme(studio, `Beach joke number ${String(index)}`),
      );
    }

    await recordRunningGag(studio, itemAt(memes, 0).run, "on");
    for (let index = 0; index < 4; index += 1) {
      const meme = itemAt(memes, index);
      await recordReaction(
        studio,
        meme.run,
        "recipient",
        index === 0 ? "loved" : "liked",
        `recipient note ${String(index + 1)}`,
      );
      await recordReaction(
        studio,
        meme.run,
        "sender",
        "fell-flat",
        `sender note ${String(index + 1)}`,
      );
    }

    const atFour = await studio.run([
      "meme",
      "brief",
      "--archetype",
      "dry-wit",
      "--archetype",
      "beach-ink",
    ]);
    expect(atFour.causeCode).toBe("SUCCESS_UNCHANGED");
    const reactions4 = fieldIn(atFour.data, "reactions");
    expect(keysOf(reactions4).indexOf("recipient")).toBeLessThan(
      keysOf(reactions4).indexOf("sender"),
    );
    expect(reactions4).toMatchObject({
      status: "read",
      recipient: { status: "too-early", count: 4 },
      sender: { status: "too-early", count: 4 },
      runningGags: [
        { run: itemAt(memes, 0).run, caption: itemAt(memes, 0).caption },
      ],
    });
    expect(JSON.stringify(fieldIn(reactions4, "recipient"))).toContain(
      "too early to tell",
    );
    expect(JSON.stringify(fieldIn(reactions4, "recipient"))).not.toContain(
      "recipient note",
    );
    const waiting4 = listIn(reactions4, "waiting");
    expect(waiting4).toHaveLength(2);
    expect(waiting4.map((item) => fieldIn(item, "run"))).toContain(
      itemAt(memes, 4).run,
    );
    expect(waiting4.map((item) => fieldIn(item, "run"))).toContain(
      itemAt(memes, 5).run,
    );

    await recordReaction(
      studio,
      itemAt(memes, 4).run,
      "recipient",
      "fell-flat",
      "recipient note 5",
    );

    const atFiveRecipient = await studio.run([
      "meme",
      "brief",
      "--archetype",
      "dry-wit",
      "--archetype",
      "beach-ink",
    ]);
    expect(atFiveRecipient.causeCode).toBe("SUCCESS_UNCHANGED");
    const reactions5 = fieldIn(atFiveRecipient.data, "reactions");
    expect(reactions5).toMatchObject({
      status: "read",
      recipient: {
        status: "ready",
        total: 5,
        overall: {
          loved: "1 of 5",
          liked: "3 of 5",
          fellFlat: "1 of 5",
        },
        byLens: [
          {
            pack: "dry-wit@1",
            slot: "delivery",
            total: 5,
            counts: {
              loved: "1 of 5",
              liked: "3 of 5",
              fellFlat: "1 of 5",
            },
          },
        ],
      },
      sender: { status: "too-early", count: 4 },
      waiting: [
        { run: itemAt(memes, 5).run, caption: itemAt(memes, 5).caption },
      ],
    });
    expect(JSON.stringify(reactions5)).not.toContain("%");

    await recordRunningGag(studio, itemAt(memes, 0).run, "off");
    const gagOffBrief = await studio.run([
      "meme",
      "brief",
      "--archetype",
      "dry-wit",
    ]);
    expect(
      fieldIn(fieldIn(gagOffBrief.data, "reactions"), "runningGags"),
    ).toEqual([]);
  });

  test("C3 and C4: Lens with only fell-flat stays in brief, and one unreadable file is named while brief succeeds", async () => {
    const privateFolder = testFolder("acs-react-c34-");
    const studio = skeleton({ privateFolder });
    const beforeBrief = await studio.run([
      "meme",
      "brief",
      "--archetype",
      "dry-wit",
    ]);
    expect(beforeBrief.causeCode).toBe("SUCCESS_UNCHANGED");

    const memes = [];
    for (let index = 1; index <= 5; index += 1) {
      const created = await makePromotedMeme(
        studio,
        `Flat crab ${String(index)}`,
        ["dry-wit"],
      );
      memes.push(created);
      await recordReaction(studio, created.run, "recipient", "fell-flat");
    }

    const brokenPath = join(
      privateFolder,
      "reactions",
      `${itemAt(memes, 0).artifact}.sender.json`,
    );
    writeFileSync(brokenPath, "{corrupt json");

    const brokenArtifactPath = join(
      studio.stateRoot,
      "catalogue",
      "artifacts",
      "art-run-broken-1.json",
    );
    writeFileSync(brokenArtifactPath, "{not valid json");

    const afterBrief = await studio.run([
      "meme",
      "brief",
      "--archetype",
      "dry-wit",
    ]);
    expect(afterBrief.causeCode).toBe("SUCCESS_UNCHANGED");
    expect(fieldIn(afterBrief.data, "lenses")).toEqual(
      fieldIn(beforeBrief.data, "lenses"),
    );
    expect(fieldIn(afterBrief.data, "avoid")).toEqual(
      fieldIn(beforeBrief.data, "avoid"),
    );
    expect(fieldIn(afterBrief.data, "items")).toEqual(
      fieldIn(beforeBrief.data, "items"),
    );
    const reactions = fieldIn(afterBrief.data, "reactions");
    expect(reactions).toMatchObject({
      status: "read",
      recipient: {
        status: "ready",
        total: 5,
        overall: { loved: "0 of 5", liked: "0 of 5", fellFlat: "5 of 5" },
      },
    });
    const unreadable = listIn(reactions, "unreadable");
    expect(unreadable).toHaveLength(2);
    expect(JSON.stringify(unreadable)).toContain(
      `${itemAt(memes, 0).artifact}.sender.json`,
    );
    expect(JSON.stringify(unreadable)).toContain("art-run-broken-1.json");
    expect(afterBrief.message).toContain("counts leave out");
  });

  test("generated model test (seed=20261228): random sequences of reactions and running gags match independent model", async () => {
    const seed = 20261228;
    process.stdout.write(
      `reaction-brief generated test seed=${String(seed)}\n`,
    );
    let state = seed >>> 0;
    const nextInt = (max: number) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state % max;
    };

    const privateFolder = testFolder("acs-react-gen-");
    const studio = skeleton({ privateFolder });
    const memes = [];
    const dryWitArtifacts = new Set<string>();
    const captionByArtifact = new Map<string, string>();
    for (let index = 1; index <= 12; index += 1) {
      const hasDryWit = index % 2 === 0;
      const made = await makePromotedMeme(
        studio,
        `Model crab ${String(index)}`,
        hasDryWit ? ["dry-wit"] : [],
      );
      memes.push(made);
      if (hasDryWit) dryWitArtifacts.add(made.artifact);
      captionByArtifact.set(made.artifact, made.caption);
    }

    const senderModel = new Map<string, ModelEntry>();
    const recipientModel = new Map<string, ModelEntry>();
    const gagModel = new Map<string, boolean>();

    for (let step = 0; step < 30; step += 1) {
      await applyModelStep({
        studio,
        memes,
        nextInt,
        step,
        senderModel,
        recipientModel,
        gagModel,
      });
    }

    const brief = await studio.run(["meme", "brief", "--archetype", "dry-wit"]);
    expect(brief.causeCode).toBe("SUCCESS_UNCHANGED");
    const reactions = fieldIn(brief.data, "reactions");

    expect(fieldIn(reactions, "recipient")).toMatchObject(
      summarizeModel(recipientModel, dryWitArtifacts),
    );
    expect(fieldIn(reactions, "sender")).toMatchObject(
      summarizeModel(senderModel, dryWitArtifacts),
    );

    if (recipientModel.size >= 5) {
      expect(listIn(fieldIn(reactions, "recipient"), "words")).toMatchObject(
        expectedModelWords(recipientModel, captionByArtifact),
      );
    }
    if (senderModel.size >= 5) {
      expect(listIn(fieldIn(reactions, "sender"), "words")).toMatchObject(
        expectedModelWords(senderModel, captionByArtifact),
      );
    }

    const expectedWaiting = memes
      .filter((meme) => !recipientModel.has(meme.artifact))
      .map((meme) => meme.run)
      .toSorted();
    const actualWaiting = listIn(reactions, "waiting")
      .map((item) => String(fieldIn(item, "run")))
      .toSorted();
    expect(actualWaiting).toEqual(expectedWaiting);

    const expectedGags = memes
      .filter((meme) => gagModel.get(meme.artifact) === true)
      .map((meme) => meme.run)
      .toSorted();
    const actualGags = listIn(reactions, "runningGags")
      .map((item) => String(fieldIn(item, "run")))
      .toSorted();
    expect(actualGags).toEqual(expectedGags);
  });
});
