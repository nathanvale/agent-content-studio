import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  collectAllFiles,
  fieldIn,
  listIn,
  madeUpConcept,
  planMeme,
  promoteMeme,
  setTestSpendingCap,
  stringListIn,
  textIn,
} from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

function writeNamed(
  studio: ReturnType<typeof skeleton>,
  name: string,
  concept: unknown,
): string {
  const path = join(studio.home, name);
  writeFileSync(path, JSON.stringify(concept));
  return path;
}

describe("Concept new label and image Studio isolation", () => {
  test("D1: 2 or 3 Concepts without new are refused, 1 alone is allowed, non-true new values are refused", async () => {
    const studio = skeleton();
    const first = writeNamed(studio, "c1.json", {
      ...madeUpConcept,
      caption: "First beach crab",
    });
    const second = writeNamed(studio, "c2.json", {
      ...madeUpConcept,
      caption: "Second beach crab",
    });
    const third = writeNamed(studio, "c3.json", {
      ...madeUpConcept,
      caption: "Third beach crab",
    });

    const oneOk = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      first,
    ]);
    expect(oneOk.causeCode).toBe("SUCCESS_UNCHANGED");

    const twoRefused = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      first,
      "--concept",
      second,
    ]);
    expect(twoRefused.causeCode).toBe("DOMAIN_CONCEPT_UNREADABLE");
    expect(twoRefused.message).toContain('"new": true');

    const threeRefused = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      first,
      "--concept",
      second,
      "--concept",
      third,
    ]);
    expect(threeRefused.causeCode).toBe("DOMAIN_CONCEPT_UNREADABLE");
    expect(threeRefused.message).toContain('"new": true');

    for (const badValue of [false, "true", 1, null]) {
      const badFile = writeNamed(studio, "bad-new.json", {
        ...madeUpConcept,
        new: badValue,
      });
      const refused = await studio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        badFile,
      ]);
      expect(refused.causeCode, String(badValue)).toBe(
        "DOMAIN_CONCEPT_UNREADABLE",
      );
    }

    const secondNew = writeNamed(studio, "c2-new.json", {
      ...madeUpConcept,
      caption: "Second beach crab",
      new: true,
    });
    const twoOk = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      first,
      "--concept",
      secondNew,
    ]);
    expect(twoOk.causeCode).toBe("SUCCESS_UNCHANGED");
    const choices = listIn(twoOk.data, "choices");
    expect(fieldIn(choices[0], "new")).toBe(false);
    expect(fieldIn(choices[1], "new")).toBe(true);
    expect(twoOk.message).toContain("[new]");
  });

  test("D2: new label changes no fingerprint and does not make two identical Concepts distinct", async () => {
    const studioA = skeleton();
    const studioB = skeleton();
    const plainPlan = await planMeme(studioA, madeUpConcept);
    const newPlan = await planMeme(studioB, { ...madeUpConcept, new: true });
    expect(newPlan.run).toBe(plainPlan.run);
    expect(newPlan.fingerprint).toBe(plainPlan.fingerprint);
    expect(fieldIn(newPlan.plan.data, "new")).toBe(true);
    expect(newPlan.plan.message).toContain("labelled new");

    const studioDup = skeleton();
    const plainPath = writeNamed(studioDup, "plain.json", madeUpConcept);
    const labelledPath = writeNamed(studioDup, "labelled.json", {
      ...madeUpConcept,
      new: true,
    });
    const dupRefused = await studioDup.run([
      "meme",
      "make",
      "plan",
      "--concept",
      plainPath,
      "--concept",
      labelledPath,
    ]);
    expect(dupRefused.causeCode).toBe("DOMAIN_CONCEPT_UNREADABLE");
    expect(dupRefused.message).toContain("same Concept");
  });

  test("E1: recorded Reaction words never reach image Studio request, plan, run record, catalogue, journal, or Keep copy", async () => {
    const privateFolder = testFolder("acs-react-e1-");
    const studio = skeleton({ privateFolder });
    await setTestSpendingCap(studio.stateRoot);
    const first = await planMeme(studio, {
      ...madeUpConcept,
      caption: "First umbrella crab",
    });
    expect((await studio.run(first.yes)).causeCode).toBe("SUCCESS_COMPLETED");
    expect((await promoteMeme(studio, `art-${first.run}`)).causeCode).toBe(
      "SUCCESS_COMPLETED",
    );

    const distinctiveWords = "umbrella-sandcastle-distinctive-phrase-8842";
    const reactionPlan = await studio.run([
      "meme",
      "reaction",
      "plan",
      first.run,
      "--from",
      "recipient",
      "--as",
      "loved",
      "--words",
      distinctiveWords,
    ]);
    expect(reactionPlan.causeCode).toBe("SUCCESS_UNCHANGED");
    expect(
      (await studio.run(stringListIn(reactionPlan.data, "yesCommand")))
        .causeCode,
    ).toBe("SUCCESS_COMPLETED");

    const second = await planMeme(studio, {
      ...madeUpConcept,
      caption: "Second umbrella crab",
    });
    expect(JSON.stringify(second.plan)).not.toContain(distinctiveWords);
    const madeSecond = await studio.run(second.yes);
    expect(madeSecond.causeCode).toBe("SUCCESS_COMPLETED");
    expect((await promoteMeme(studio, `art-${second.run}`)).causeCode).toBe(
      "SUCCESS_COMPLETED",
    );

    const lastSent = studio.fakes.imageStudio.sent.at(-1);
    expect(lastSent).toBeDefined();
    expect(lastSent?.prompt).not.toContain(distinctiveWords);
    expect(lastSent?.caption).not.toContain(distinctiveWords);
    const lastCall = studio.fakes.imageStudio.calls.at(-1);
    expect(JSON.stringify(lastCall)).not.toContain(distinctiveWords);

    for (const file of collectAllFiles(studio.stateRoot)) {
      expect(readFileSync(file, "latin1"), file).not.toContain(
        distinctiveWords,
      );
    }
    for (const copy of studio.fakes.keep.puts) {
      for (const file of copy.files) {
        expect(new TextDecoder().decode(file.bytes), file.path).not.toContain(
          distinctiveWords,
        );
      }
    }
    expect(textIn(second.plan.data, "run")).not.toBe(first.run);
  });

  test('item 7: meme make plan --help says 2 or 3 Concepts need at least one "new": true', async () => {
    const studio = skeleton();
    const help = await studio.runPlain(["meme", "make", "plan", "--help"]);
    expect(help.exitCode, `${help.stderr}${help.stdout}`).toBe(0);
    expect(help.stdout).toContain("2 or 3");
    expect(help.stdout).toContain('"new": true');
  });
});
