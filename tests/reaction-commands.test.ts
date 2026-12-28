import { describe, expect, spyOn, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ArtifactKey } from "../src/artifact/rules.ts";
import { Catalogue } from "../src/catalogue/catalogue.ts";
import {
  collectAllFiles,
  fieldIn,
  madeUpConcept,
  makeFinalMeme,
  planMeme,
  stringListIn,
} from "./support/meme.ts";
import { makePreview, skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

describe("meme reaction commands, concurrency, and privacy", () => {
  test("B1 and B2: wrong yes or stale yes after recorded value changed is refused and writes nothing", async () => {
    const privateFolder = testFolder("acs-react-b12-");
    const studio = skeleton({ privateFolder });
    const meme = await makeFinalMeme(studio, "Yes guard crab");

    const badYes = await studio.run([
      "meme",
      "reaction",
      meme.run,
      "--from",
      "recipient",
      "--as",
      "loved",
      "--yes",
      "0".repeat(64),
    ]);
    expect(badYes.causeCode).toBe("DOMAIN_YES_MISMATCH");
    expect(existsSync(join(privateFolder, "reactions"))).toBe(false);

    const planA = await studio.run([
      "meme",
      "reaction",
      "plan",
      meme.run,
      "--from",
      "recipient",
      "--as",
      "loved",
    ]);
    const planB = await studio.run([
      "meme",
      "reaction",
      "plan",
      meme.run,
      "--from",
      "recipient",
      "--as",
      "liked",
    ]);
    expect(planA.causeCode).toBe("SUCCESS_UNCHANGED");
    expect(planB.causeCode).toBe("SUCCESS_UNCHANGED");

    const writeA = await studio.run(stringListIn(planA.data, "yesCommand"));
    expect(writeA.causeCode).toBe("SUCCESS_COMPLETED");

    const staleWriteB = await studio.run(
      stringListIn(planB.data, "yesCommand"),
    );
    expect(staleWriteB.causeCode).toBe("DOMAIN_YES_MISMATCH");
    const onDisk: unknown = JSON.parse(
      readFileSync(
        join(privateFolder, "reactions", `${meme.artifact}.recipient.json`),
        "utf8",
      ),
    );
    expect(fieldIn(onDisk, "choice")).toBe("loved");

    for (let round = 0; round < 6; round += 1) {
      const raceMeme = await makeFinalMeme(
        studio,
        `Concurrent yes crab ${String(round)}`,
      );
      const racePlanA = await studio.run([
        "meme",
        "reaction",
        "plan",
        raceMeme.run,
        "--from",
        "recipient",
        "--as",
        "loved",
      ]);
      const racePlanB = await studio.run([
        "meme",
        "reaction",
        "plan",
        raceMeme.run,
        "--from",
        "recipient",
        "--as",
        "fell-flat",
      ]);
      expect(racePlanA.causeCode).toBe("SUCCESS_UNCHANGED");
      expect(racePlanB.causeCode).toBe("SUCCESS_UNCHANGED");
      const [resA, resB] = await Promise.all([
        studio.run(stringListIn(racePlanA.data, "yesCommand")),
        studio.run(stringListIn(racePlanB.data, "yesCommand")),
      ]);
      const codes = [resA.causeCode, resB.causeCode];
      expect(codes.filter((code) => code === "SUCCESS_COMPLETED")).toHaveLength(
        1,
      );
      const loser = codes.find((code) => code !== "SUCCESS_COMPLETED") ?? "";
      expect(["DOMAIN_YES_MISMATCH", "DOMAIN_CHANGE_HELD"]).toContain(loser);
    }
  });

  test("B3: sender fell-flat and recipient loved are both kept concurrently and updated independently", async () => {
    const privateFolder = testFolder("acs-react-b3-");
    const studio = skeleton({ privateFolder });
    const meme = await makeFinalMeme(studio, "Concurrent crab");

    const senderPlan = await studio.run([
      "meme",
      "reaction",
      "plan",
      meme.run,
      "--from",
      "sender",
      "--as",
      "fell-flat",
      "--words",
      "missed the punchline",
    ]);
    const recipientPlan = await studio.run([
      "meme",
      "reaction",
      "plan",
      meme.run,
      "--from",
      "recipient",
      "--as",
      "loved",
      "--words",
      "laughed out loud",
    ]);
    expect(senderPlan.causeCode).toBe("SUCCESS_UNCHANGED");
    expect(recipientPlan.causeCode).toBe("SUCCESS_UNCHANGED");

    const [senderRes, recipientRes] = await Promise.all([
      studio.run(stringListIn(senderPlan.data, "yesCommand")),
      studio.run(stringListIn(recipientPlan.data, "yesCommand")),
    ]);
    expect(senderRes.causeCode, senderRes.message).toBe("SUCCESS_COMPLETED");
    expect(recipientRes.causeCode, recipientRes.message).toBe(
      "SUCCESS_COMPLETED",
    );

    const senderFile = join(
      privateFolder,
      "reactions",
      `${meme.artifact}.sender.json`,
    );
    const recipientFile = join(
      privateFolder,
      "reactions",
      `${meme.artifact}.recipient.json`,
    );
    expect(JSON.parse(readFileSync(senderFile, "utf8"))).toMatchObject({
      from: "sender",
      choice: "fell-flat",
      words: "missed the punchline",
    });
    expect(JSON.parse(readFileSync(recipientFile, "utf8"))).toMatchObject({
      from: "recipient",
      choice: "loved",
      words: "laughed out loud",
    });

    const updateSenderPlan = await studio.run([
      "meme",
      "reaction",
      "plan",
      meme.run,
      "--from",
      "sender",
      "--as",
      "liked",
    ]);
    expect(updateSenderPlan.causeCode).toBe("SUCCESS_UNCHANGED");
    const updated = await studio.run(
      stringListIn(updateSenderPlan.data, "yesCommand"),
    );
    expect(updated.causeCode).toBe("SUCCESS_COMPLETED");
    expect(JSON.parse(readFileSync(senderFile, "utf8"))).toMatchObject({
      choice: "liked",
      words: null,
    });
    expect(JSON.parse(readFileSync(recipientFile, "utf8"))).toMatchObject({
      choice: "loved",
      words: "laughed out loud",
    });
  });

  test("B4 and B5: invalid choice, flag combinations, Preview, unknown Run, and audio Artifact are refused", async () => {
    const privateFolder = testFolder("acs-react-b45-");
    const studio = skeleton({ privateFolder });
    const finalMeme = await makeFinalMeme(studio, "Final crab");

    const badChoice = await studio.run([
      "meme",
      "reaction",
      "plan",
      finalMeme.run,
      "--from",
      "recipient",
      "--as",
      "hilarious",
    ]);
    expect(badChoice.causeCode).not.toBe("SUCCESS_UNCHANGED");
    expect(badChoice.message).toContain("loved");
    expect(badChoice.message).toContain("liked");
    expect(badChoice.message).toContain("fell-flat");

    const bothShapes = await studio.run([
      "meme",
      "reaction",
      "plan",
      finalMeme.run,
      "--from",
      "recipient",
      "--as",
      "loved",
      "--running-gag",
      "on",
    ]);
    expect(bothShapes.causeCode).toBe("DOMAIN_REACTION_INVALID");

    const neitherShape = await studio.run([
      "meme",
      "reaction",
      "plan",
      finalMeme.run,
    ]);
    expect(neitherShape.causeCode).toBe("DOMAIN_REACTION_INVALID");

    const lovedPlan = await studio.run([
      "meme",
      "reaction",
      "plan",
      finalMeme.run,
      "--from",
      "recipient",
      "--as",
      "loved",
    ]);
    expect(lovedPlan.message).toContain("🏆 loved it");

    const { run: previewRun, yes: previewYes } = await planMeme(studio, {
      ...madeUpConcept,
      caption: "Preview crab",
    });
    expect((await studio.run(previewYes)).causeCode).toBe("SUCCESS_COMPLETED");
    const onPreview = await studio.run([
      "meme",
      "reaction",
      "plan",
      previewRun,
      "--from",
      "recipient",
      "--as",
      "liked",
    ]);
    expect(onPreview.causeCode).toBe("DOMAIN_ARTIFACT_NOT_FINAL");
    expect(onPreview.repairAction).toContain("meme reaction plan");
    expect(onPreview.repairAction).not.toContain("publish");

    const onUnknown = await studio.run([
      "meme",
      "reaction",
      "plan",
      "run-missing-999",
      "--from",
      "recipient",
      "--as",
      "liked",
    ]);
    expect(onUnknown.causeCode).toBe("DOMAIN_RUN_UNKNOWN");

    await makePreview(studio, "run-audio-1");
    const promotedAudio = await studio.run([
      "artifact",
      "promote",
      "art-run-audio-1",
    ]);
    expect(promotedAudio.causeCode).toBe("SUCCESS_COMPLETED");
    const onAudio = await studio.run([
      "meme",
      "reaction",
      "plan",
      "run-audio-1",
      "--from",
      "recipient",
      "--as",
      "liked",
    ]);
    expect(onAudio.causeCode).toBe("DOMAIN_REACTION_INVALID");
  });

  test("a meme that is gone once the command holds its lock keeps the cause of the lookup", async () => {
    const privateFolder = testFolder("acs-react-gone-");
    const studio = skeleton({ privateFolder });
    const meme = await makeFinalMeme(studio, "Vanishing crab");
    const plan = await studio.run([
      "meme",
      "reaction",
      "plan",
      meme.run,
      "--from",
      "recipient",
      "--as",
      "loved",
    ]);
    const yes = stringListIn(plan.data, "yesCommand");
    const key = ArtifactKey.parse(meme.artifact);
    if (!key.ok) throw new Error(key.cause);
    const found = new Catalogue(join(studio.stateRoot, "catalogue")).artifact(
      key.value,
    );
    const lookup = spyOn(Catalogue.prototype, "artifact")
      .mockReturnValue({ kind: "missing" })
      .mockReturnValueOnce(found);
    try {
      const refused = await studio.run(yes);
      expect(lookup).toHaveBeenCalledTimes(2);
      expect(refused.causeCode, refused.message).toBe("DOMAIN_RUN_UNKNOWN");
    } finally {
      lookup.mockRestore();
    }
    expect(existsSync(join(privateFolder, "reactions"))).toBe(false);
  });

  test("B6 and B7: Reaction leaves Keep copy and Artifact record byte-for-byte unchanged, and words never enter stateRoot or errors", async () => {
    const privateFolder = testFolder("acs-react-b67-");
    const studio = skeleton({ privateFolder });
    const meme = await makeFinalMeme(studio, "Private words crab");
    const artifactPath = join(
      studio.stateRoot,
      "catalogue",
      "artifacts",
      `${meme.artifact}.json`,
    );
    const artifactBefore = readFileSync(artifactPath);
    const keepHashBefore = studio.fakes.keep.puts[0]?.contentHash;
    expect(keepHashBefore).toBeDefined();
    const keepPutsBefore = studio.fakes.keep.puts.length;

    const secretWords = "sandcastle-giggle-token-9142";
    const plan = await studio.run([
      "meme",
      "reaction",
      "plan",
      meme.run,
      "--from",
      "recipient",
      "--as",
      "fell-flat",
      "--words",
      secretWords,
    ]);
    expect(plan.causeCode).toBe("SUCCESS_UNCHANGED");
    const done = await studio.run(stringListIn(plan.data, "yesCommand"));
    expect(done.causeCode).toBe("SUCCESS_COMPLETED");

    expect(Buffer.compare(readFileSync(artifactPath), artifactBefore)).toBe(0);
    expect(studio.fakes.keep.puts[0]?.contentHash).toBe(keepHashBefore);
    expect(studio.fakes.keep.puts).toHaveLength(keepPutsBefore);

    for (const file of collectAllFiles(studio.stateRoot)) {
      const content = readFileSync(file, "latin1");
      expect(content, file).not.toContain(secretWords);
      expect(content, file).not.toContain("fell-flat");
    }

    const tooLongSecret = `secret-too-long-${"x".repeat(190)}`;
    const badWords = await studio.run([
      "meme",
      "reaction",
      "plan",
      meme.run,
      "--from",
      "sender",
      "--as",
      "liked",
      "--words",
      tooLongSecret,
    ]);
    expect(badWords.causeCode).toBe("DOMAIN_REACTION_INVALID");
    expect(badWords.message).not.toContain("secret-too-long");

    const controlSecret = "secret-line-one\nsecret-line-two";
    const badControl = await studio.run([
      "meme",
      "reaction",
      "plan",
      meme.run,
      "--from",
      "sender",
      "--as",
      "liked",
      "--words",
      controlSecret,
    ]);
    expect(badControl.causeCode).toBe("DOMAIN_REACTION_INVALID");
    expect(badControl.message).not.toContain("secret-line-one");
  });
});
