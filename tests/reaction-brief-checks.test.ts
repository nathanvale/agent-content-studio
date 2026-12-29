import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { HandedInImageStudio } from "../src/handed-in/image-studio.ts";
import { readBytes } from "../src/shared/read-bytes.ts";
import {
  completeHandInRun,
  fieldIn,
  handInFlags,
  listIn,
  madeUpConcept,
  makeFinalMeme,
  planMeme,
  promoteMeme,
  stringListIn,
  textIn,
} from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

function itemAt<T>(items: readonly T[], index: number): T {
  const found = items[index];
  if (found === undefined)
    throw new Error(`Expected item at index ${String(index)}.`);
  return found;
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

describe("meme brief reactions edge cases and ordering", () => {
  test("item 1: damaged Artifact record or handed-in Concept does not blame a healthy Reaction and counts as one left out", async () => {
    const privateFolder = testFolder("acs-reactfix-item1a-");
    const studio = skeleton({ privateFolder });
    const meme = await makeFinalMeme(studio, "Damaged artifact crab");
    await recordReaction(studio, meme.run, "recipient", "loved", "great crab");

    const artifactPath = join(
      studio.stateRoot,
      "catalogue",
      "artifacts",
      `${meme.artifact}.json`,
    );
    writeFileSync(artifactPath, "{damaged artifact json");

    const briefA = await studio.run([
      "meme",
      "brief",
      "--archetype",
      "dry-wit",
    ]);
    expect(briefA.causeCode).toBe("SUCCESS_UNCHANGED");
    const reactionsA = fieldIn(briefA.data, "reactions");
    const unreadableA = listIn(reactionsA, "unreadable");
    expect(unreadableA).toHaveLength(1);
    const issueA = itemAt(unreadableA, 0);
    expect(textIn(issueA, "path")).toContain(`${meme.artifact}.json`);
    expect(textIn(issueA, "reason")).not.toContain(
      "does not match a final meme Artifact",
    );
    expect(textIn(issueA, "reason")).toContain("was not checked");
    expect(textIn(issueA, "reason")).toContain(`${meme.artifact}.json`);
    expect(briefA.message).toContain("leave out 1 unreadable file");

    const privateFolderB = testFolder("acs-reactfix-item1b-");
    const handInStudio = skeleton({
      privateFolder: privateFolderB,
      imageStudioPort: (stateRoot) =>
        new HandedInImageStudio(join(stateRoot, "hand-in"), readBytes),
    });
    const planned = await planMeme(
      handInStudio,
      { ...madeUpConcept, caption: "Handed-in crab" },
      [...handInFlags],
    );
    const handInPath = join(
      handInStudio.stateRoot,
      "hand-in",
      `${planned.run}.png`,
    );
    await completeHandInRun(handInStudio, planned.yes, handInPath, 11);
    const handInArtifact = `art-${planned.run}`;
    expect((await promoteMeme(handInStudio, handInArtifact)).causeCode).toBe(
      "SUCCESS_COMPLETED",
    );
    await recordReaction(
      handInStudio,
      planned.run,
      "recipient",
      "liked",
      "nice drawing",
    );

    const conceptPath = join(
      handInStudio.stateRoot,
      "catalogue",
      "concepts",
      `${handInArtifact}.json`,
    );
    writeFileSync(conceptPath, "{damaged concept json");

    const briefB = await handInStudio.run([
      "meme",
      "brief",
      "--archetype",
      "dry-wit",
    ]);
    expect(briefB.causeCode).toBe("SUCCESS_UNCHANGED");
    const reactionsB = fieldIn(briefB.data, "reactions");
    const unreadableB = listIn(reactionsB, "unreadable");
    expect(unreadableB).toHaveLength(1);
    const issueB = itemAt(unreadableB, 0);
    expect(textIn(issueB, "path")).toContain(`${handInArtifact}.json`);
    expect(textIn(issueB, "reason")).not.toContain(
      "does not match a final meme Artifact",
    );
    expect(textIn(issueB, "reason")).toContain("Reaction file itself is fine");
    expect(textIn(issueB, "reason")).toContain(`${handInArtifact}.json`);
    expect(briefB.message).toContain("leave out 1 unreadable file");

    const orphanReaction = join(
      privateFolderB,
      "reactions",
      "art-run-orphan-999.sender.json",
    );
    writeFileSync(
      orphanReaction,
      JSON.stringify({
        version: 1,
        artifact: "art-run-orphan-999",
        imageSha256: "a".repeat(64),
        from: "sender",
        choice: "loved",
        words: null,
      }),
    );
    const briefOrphan = await handInStudio.run([
      "meme",
      "brief",
      "--archetype",
      "dry-wit",
    ]);
    const unreadableOrphan = listIn(
      fieldIn(briefOrphan.data, "reactions"),
      "unreadable",
    );
    const orphanIssue = unreadableOrphan.find((entry) =>
      textIn(entry, "path").includes("art-run-orphan-999.sender.json"),
    );
    expect(orphanIssue).toBeDefined();
    expect(textIn(orphanIssue, "reason")).toContain(
      "does not match a final meme Artifact",
    );
  });

  test("item 3: stray file such as .DS_Store is named in data but message does not say counts leave it out", async () => {
    const privateFolder = testFolder("acs-reactfix-item3-");
    const studio = skeleton({ privateFolder });
    const meme = await makeFinalMeme(studio, "Stray file crab");
    await recordReaction(studio, meme.run, "recipient", "loved");

    writeFileSync(join(privateFolder, "reactions", ".DS_Store"), "finder");

    const brief = await studio.run(["meme", "brief", "--archetype", "dry-wit"]);
    expect(brief.causeCode).toBe("SUCCESS_UNCHANGED");
    const reactions = fieldIn(brief.data, "reactions");
    expect(JSON.stringify(reactions)).toContain(".DS_Store");
    expect(listIn(reactions, "unreadable")).toEqual([]);
    expect(brief.message).not.toContain("leave out");
  });

  test("item 4 and words limit: tries 1 to 12 order numerically newest first in words, waiting, and runningGags, and words cap at 10", async () => {
    const privateFolder = testFolder("acs-reactfix-item4-");
    const studio = skeleton({ privateFolder });

    const tries: {
      readonly run: string;
      readonly artifact: string;
      readonly caption: string;
    }[] = [];
    const firstCaption = "Try 1 crab";
    const first = await makeFinalMeme(studio, firstCaption);
    tries.push({ ...first, caption: firstCaption });

    for (let number = 2; number <= 12; number += 1) {
      const caption = `Try ${String(number)} crab`;
      const prevRun = itemAt(tries, tries.length - 1).run;
      const planned = await planMeme(studio, { ...madeUpConcept, caption }, [
        "--try-again",
        prevRun,
      ]);
      expect((await studio.run(planned.yes)).causeCode).toBe(
        "SUCCESS_COMPLETED",
      );
      const artifact = `art-${planned.run}`;
      expect((await promoteMeme(studio, artifact)).causeCode).toBe(
        "SUCCESS_COMPLETED",
      );
      tries.push({ run: planned.run, artifact, caption });
    }

    for (const entry of tries) {
      await recordRunningGag(studio, entry.run, "on");
    }

    const waitingBrief = await studio.run([
      "meme",
      "brief",
      "--archetype",
      "dry-wit",
    ]);
    expect(waitingBrief.causeCode).toBe("SUCCESS_UNCHANGED");
    const waitingReactions = fieldIn(waitingBrief.data, "reactions");
    const expectedRunsNewestFirst = tries
      .toReversed()
      .map((entry) => entry.run);
    expect(
      listIn(waitingReactions, "waiting").map((entry) => textIn(entry, "run")),
    ).toEqual(expectedRunsNewestFirst);
    expect(
      listIn(waitingReactions, "runningGags").map((entry) =>
        textIn(entry, "run"),
      ),
    ).toEqual(expectedRunsNewestFirst);

    for (let index = 0; index < tries.length; index += 1) {
      const entry = itemAt(tries, index);
      await recordReaction(
        studio,
        entry.run,
        "recipient",
        "loved",
        `note for try ${String(index + 1)}`,
      );
    }

    const wordsBrief = await studio.run([
      "meme",
      "brief",
      "--archetype",
      "dry-wit",
    ]);
    expect(wordsBrief.causeCode).toBe("SUCCESS_UNCHANGED");
    const words = listIn(
      fieldIn(fieldIn(wordsBrief.data, "reactions"), "recipient"),
      "words",
    );
    expect(words).toHaveLength(10);
    expect(words.map((entry) => textIn(entry, "run"))).toEqual(
      expectedRunsNewestFirst.slice(0, 10),
    );
    expect(words.map((entry) => textIn(entry, "caption"))).toEqual(
      tries
        .toReversed()
        .slice(0, 10)
        .map((entry) => entry.caption),
    );
  });

  test("item 2g: unreadable recipient reaction file is not listed as waiting", async () => {
    const privateFolder = testFolder("acs-reactfix-item2g-");
    const studio = skeleton({ privateFolder });
    const meme = await makeFinalMeme(studio, "Corrupt recipient crab");
    const other = await makeFinalMeme(studio, "Waiting crab");
    await recordReaction(studio, meme.run, "sender", "liked");

    writeFileSync(
      join(privateFolder, "reactions", `${meme.artifact}.recipient.json`),
      "{corrupt recipient json",
    );

    const brief = await studio.run(["meme", "brief", "--archetype", "dry-wit"]);
    expect(brief.causeCode).toBe("SUCCESS_UNCHANGED");
    const reactions = fieldIn(brief.data, "reactions");
    const waitingRuns = listIn(reactions, "waiting").map((entry) =>
      textIn(entry, "run"),
    );
    expect(waitingRuns).not.toContain(meme.run);
    expect(waitingRuns).toContain(other.run);
    expect(JSON.stringify(listIn(reactions, "unreadable"))).toContain(
      `${meme.artifact}.recipient.json`,
    );
  });
});
