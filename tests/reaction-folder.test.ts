import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  fieldIn,
  listIn,
  madeUpConcept,
  makeFinalMeme,
  planMeme,
  setTestSpendingCap,
  stringListIn,
  textIn,
} from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

describe("meme reaction private folder safety", () => {
  test("A1: null, missing, and unreadable private folder give three distinct answers in reaction commands and brief", async () => {
    const nullStudio = skeleton({ privateFolder: null });
    const nullMeme = await makeFinalMeme(nullStudio, "Null folder crab");
    const nullPlan = await nullStudio.run([
      "meme",
      "reaction",
      "plan",
      nullMeme.run,
      "--from",
      "recipient",
      "--as",
      "loved",
    ]);
    expect(nullPlan.causeCode).toBe("DOMAIN_REACTION_FOLDER");
    expect(nullPlan.message).toContain("no private folder");
    const nullWrite = await nullStudio.run([
      "meme",
      "reaction",
      nullMeme.run,
      "--from",
      "recipient",
      "--as",
      "loved",
      "--yes",
      "0".repeat(64),
    ]);
    expect(nullWrite.causeCode).toBe("DOMAIN_REACTION_FOLDER");
    expect(nullWrite.message).toContain("no private folder");
    const nullBrief = await nullStudio.run([
      "meme",
      "brief",
      "--archetype",
      "dry-wit",
    ]);
    expect(nullBrief.causeCode).toBe("SUCCESS_UNCHANGED");
    const settingsPath = join(nullStudio.stateRoot, "settings.json");
    const example = '{ "private-folder": "/path/to/private-studio" }';
    expect(fieldIn(nullBrief.data, "reactions")).toEqual({
      status: "no-private-folder",
      path: settingsPath,
      repair: `To set one, add ${example} to ${settingsPath}, naming an existing folder outside this repository.`,
    });
    expect(nullBrief.message).toContain(settingsPath);
    expect(nullBrief.message).toContain(example);

    const missingPath = join(testFolder("acs-react-miss-"), "absent");
    const missingStudio = skeleton({ privateFolder: missingPath });
    const missingMeme = await makeFinalMeme(
      missingStudio,
      "Missing folder crab",
    );
    const missingPlan = await missingStudio.run([
      "meme",
      "reaction",
      "plan",
      missingMeme.run,
      "--from",
      "recipient",
      "--as",
      "loved",
    ]);
    expect(missingPlan.causeCode).toBe("DOMAIN_REACTION_FOLDER");
    expect(missingPlan.message).toContain("missing");
    expect(existsSync(missingPath)).toBe(false);
    const missingWrite = await missingStudio.run([
      "meme",
      "reaction",
      missingMeme.run,
      "--from",
      "recipient",
      "--as",
      "loved",
      "--yes",
      "0".repeat(64),
    ]);
    expect(missingWrite.causeCode).toBe("DOMAIN_REACTION_FOLDER");
    expect(missingWrite.message).toContain("missing");
    expect(existsSync(missingPath)).toBe(false);
    const missingBrief = await missingStudio.run([
      "meme",
      "brief",
      "--archetype",
      "dry-wit",
    ]);
    expect(missingBrief.causeCode).toBe("SUCCESS_UNCHANGED");
    expect(fieldIn(missingBrief.data, "reactions")).toEqual({
      status: "folder-missing",
      path: missingPath,
    });

    const lockedPath = testFolder("acs-react-lock-");
    const lockedStudio = skeleton({ privateFolder: lockedPath });
    const lockedMeme = await makeFinalMeme(lockedStudio, "Locked folder crab");
    chmodSync(lockedPath, 0o000);
    try {
      const lockedPlan = await lockedStudio.run([
        "meme",
        "reaction",
        "plan",
        lockedMeme.run,
        "--from",
        "recipient",
        "--as",
        "loved",
      ]);
      expect(lockedPlan.causeCode).toBe("DOMAIN_REACTION_FOLDER");
      expect(lockedPlan.message).toContain("may not read, write and open");
      expect(lockedPlan.message).not.toBe(missingPlan.message);
      expect(lockedPlan.message).not.toBe(nullPlan.message);
      const lockedWrite = await lockedStudio.run([
        "meme",
        "reaction",
        lockedMeme.run,
        "--from",
        "recipient",
        "--as",
        "loved",
        "--yes",
        "0".repeat(64),
      ]);
      expect(lockedWrite.causeCode).toBe("DOMAIN_REACTION_FOLDER");
      expect(lockedWrite.message).toContain("may not read, write and open");
      const lockedBrief = await lockedStudio.run([
        "meme",
        "brief",
        "--archetype",
        "dry-wit",
      ]);
      expect(lockedBrief.causeCode).toBe("SUCCESS_UNCHANGED");
      expect(fieldIn(lockedBrief.data, "reactions")).toMatchObject({
        status: "not-readable",
        path: lockedPath,
      });
    } finally {
      chmodSync(lockedPath, 0o700);
    }
  });

  test("A2: reaction file for another Artifact key, another SHA-256, unknown version, or unknown field is unreadable", async () => {
    const privateFolder = testFolder("acs-react-a2-");
    const studio = skeleton({ privateFolder });
    const meme = await makeFinalMeme(studio, "Key check crab");
    const otherMeme = await makeFinalMeme(studio, "Other key check crab");
    const reactionsDir = join(privateFolder, "reactions");
    mkdirSync(reactionsDir, { mode: 0o700 });
    const artifactRecord: unknown = JSON.parse(
      readFileSync(
        join(
          studio.stateRoot,
          "catalogue",
          "artifacts",
          `${meme.artifact}.json`,
        ),
        "utf8",
      ),
    );
    const otherArtifactRecord: unknown = JSON.parse(
      readFileSync(
        join(
          studio.stateRoot,
          "catalogue",
          "artifacts",
          `${otherMeme.artifact}.json`,
        ),
        "utf8",
      ),
    );
    const realSha = textIn(artifactRecord, "imageSha256");
    const otherRealSha = textIn(otherArtifactRecord, "imageSha256");
    const senderFile = join(reactionsDir, `${meme.artifact}.sender.json`);

    writeFileSync(
      senderFile,
      JSON.stringify({
        version: 1,
        artifact: otherMeme.artifact,
        imageSha256: otherRealSha,
        from: "sender",
        choice: "loved",
        words: null,
      }),
    );
    const wrongKeyPlan = await studio.run([
      "meme",
      "reaction",
      "plan",
      meme.run,
      "--from",
      "sender",
      "--as",
      "liked",
    ]);
    expect(wrongKeyPlan.causeCode).toBe("DOMAIN_REACTION_FOLDER");
    const wrongKeyBrief = await studio.run([
      "meme",
      "brief",
      "--archetype",
      "dry-wit",
    ]);
    expect(wrongKeyBrief.causeCode).toBe("SUCCESS_UNCHANGED");
    const wrongKeyReactions = fieldIn(wrongKeyBrief.data, "reactions");
    expect(JSON.stringify(listIn(wrongKeyReactions, "unreadable"))).toContain(
      `${meme.artifact}.sender.json`,
    );
    expect(fieldIn(wrongKeyReactions, "sender")).toMatchObject({
      status: "too-early",
      count: 0,
    });

    writeFileSync(
      senderFile,
      JSON.stringify({
        version: 1,
        artifact: meme.artifact,
        imageSha256: "f".repeat(64),
        from: "sender",
        choice: "loved",
        words: null,
      }),
    );
    const wrongShaPlan = await studio.run([
      "meme",
      "reaction",
      "plan",
      meme.run,
      "--from",
      "sender",
      "--as",
      "liked",
    ]);
    expect(wrongShaPlan.causeCode).toBe("DOMAIN_REACTION_FOLDER");
    const wrongShaBrief = await studio.run([
      "meme",
      "brief",
      "--archetype",
      "dry-wit",
    ]);
    expect(wrongShaBrief.causeCode).toBe("SUCCESS_UNCHANGED");
    const wrongShaReactions = fieldIn(wrongShaBrief.data, "reactions");
    expect(JSON.stringify(listIn(wrongShaReactions, "unreadable"))).toContain(
      `${meme.artifact}.sender.json`,
    );
    expect(fieldIn(wrongShaReactions, "sender")).toMatchObject({
      status: "too-early",
      count: 0,
    });

    writeFileSync(
      senderFile,
      JSON.stringify({
        version: 2,
        artifact: meme.artifact,
        imageSha256: realSha,
        from: "sender",
        choice: "loved",
        words: null,
      }),
    );
    const wrongVersion = await studio.run([
      "meme",
      "reaction",
      "plan",
      meme.run,
      "--from",
      "sender",
      "--as",
      "liked",
    ]);
    expect(wrongVersion.causeCode).toBe("DOMAIN_REACTION_FOLDER");

    writeFileSync(
      senderFile,
      JSON.stringify({
        version: 1,
        artifact: meme.artifact,
        imageSha256: realSha,
        from: "sender",
        choice: "loved",
        words: null,
        extra: "nope",
      }),
    );
    const extraField = await studio.run([
      "meme",
      "reaction",
      "plan",
      meme.run,
      "--from",
      "sender",
      "--as",
      "liked",
    ]);
    expect(extraField.causeCode).toBe("DOMAIN_REACTION_FOLDER");
  });

  test("A3: symlink in place of reactions/ or a reaction file is refused, and real folder/files use 0700 and 0600", async () => {
    const privateFolder = testFolder("acs-react-a3-");
    const targetDir = testFolder("acs-react-a3-target-");
    symlinkSync(targetDir, join(privateFolder, "reactions"));
    const studio = skeleton({ privateFolder });
    const meme = await makeFinalMeme(studio, "Symlink dir crab");
    const dirLinkPlan = await studio.run([
      "meme",
      "reaction",
      "plan",
      meme.run,
      "--from",
      "recipient",
      "--as",
      "loved",
    ]);
    expect(dirLinkPlan.causeCode).toBe("DOMAIN_REACTION_FOLDER");
    const dirLinkBrief = await studio.run([
      "meme",
      "brief",
      "--archetype",
      "dry-wit",
    ]);
    expect(fieldIn(dirLinkBrief.data, "reactions")).toMatchObject({
      status: "not-readable",
    });

    const filePrivate = testFolder("acs-react-a3-file-");
    const fileStudio = skeleton({ privateFolder: filePrivate });
    const meme2 = await makeFinalMeme(fileStudio, "Symlink file crab");
    const plan = await fileStudio.run([
      "meme",
      "reaction",
      "plan",
      meme2.run,
      "--from",
      "sender",
      "--as",
      "liked",
    ]);
    expect(plan.causeCode).toBe("SUCCESS_UNCHANGED");
    const yesCmd = stringListIn(plan.data, "yesCommand");
    mkdirSync(join(filePrivate, "reactions"), { mode: 0o700 });
    const decoy = join(targetDir, "decoy.json");
    writeFileSync(decoy, "{}");
    symlinkSync(
      decoy,
      join(filePrivate, "reactions", `${meme2.artifact}.sender.json`),
    );
    const linkWrite = await fileStudio.run(yesCmd);
    expect(linkWrite.causeCode).toBe("DOMAIN_REACTION_FOLDER");
    expect(readFileSync(decoy, "utf8")).toBe("{}");

    const cleanPrivate = testFolder("acs-react-a3-mode-");
    const cleanStudio = skeleton({ privateFolder: cleanPrivate });
    const meme3 = await makeFinalMeme(cleanStudio, "Mode check crab");
    const cleanPlan = await cleanStudio.run([
      "meme",
      "reaction",
      "plan",
      meme3.run,
      "--from",
      "recipient",
      "--as",
      "loved",
      "--words",
      "big laugh at the beach",
    ]);
    expect(cleanPlan.causeCode).toBe("SUCCESS_UNCHANGED");
    const saved = await cleanStudio.run(
      stringListIn(cleanPlan.data, "yesCommand"),
    );
    expect(saved.causeCode, saved.message).toBe("SUCCESS_COMPLETED");
    const reactionsDir = join(cleanPrivate, "reactions");
    expect(statSync(reactionsDir).mode & 0o777).toBe(0o700);
    const savedFile = join(reactionsDir, `${meme3.artifact}.recipient.json`);
    expect(statSync(savedFile).mode & 0o777).toBe(0o600);
  });

  test("item 5: with no private folder, meme reaction plan on a Preview refuses missing private folder first", async () => {
    const studio = skeleton({ privateFolder: null });
    await setTestSpendingCap(studio.stateRoot);
    const { run: previewRun, yes: previewYes } = await planMeme(studio, {
      ...madeUpConcept,
      caption: "Preview without private folder crab",
    });
    expect((await studio.run(previewYes)).causeCode).toBe("SUCCESS_COMPLETED");
    const plan = await studio.run([
      "meme",
      "reaction",
      "plan",
      previewRun,
      "--from",
      "recipient",
      "--as",
      "loved",
    ]);
    expect(plan.causeCode).toBe("DOMAIN_REACTION_FOLDER");
    expect(plan.message).toContain("no private folder");
    expect(plan.message).not.toContain("Approve it");
  });
});
