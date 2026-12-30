import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { Check, Question } from "../src/doctor/rules.ts";
import { fieldOf } from "../src/pack/rules.ts";
import { fieldIn, makeFinalMeme, stringListIn } from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

describe("private-folder command refusals, fingerprint, and Setup preservation", () => {
  test("Promise 2: not set, missing folder, file in place, no permission, damaged Settings, and bad value each give their own message and repair and write nothing", async () => {
    const base = testFolder("acs-private-p2-");
    try {
      const makeStudioWithSetting = async (rawSettings: string | null) => {
        const studio = skeleton();
        const meme = await makeFinalMeme(studio, "Six cases crab");
        if (rawSettings !== null) {
          mkdirSync(studio.stateRoot, { recursive: true });
          writeFileSync(join(studio.stateRoot, "settings.json"), rawSettings);
        }
        return { studio, meme };
      };

      const notSet = await makeStudioWithSetting(null);
      const notSetRes = await notSet.studio.run([
        "meme",
        "reaction",
        "plan",
        notSet.meme.run,
        "--from",
        "recipient",
        "--as",
        "loved",
      ]);
      expect(notSetRes.causeCode).toBe("DOMAIN_REACTION_FOLDER");
      expect(notSetRes.message).toContain("settings.json");
      expect(notSetRes.message).toContain("/path/to/private-studio");
      expect(notSetRes.message).not.toContain(
        "this release has no private folder yet",
      );

      const missingPath = join(base, "missing-folder");
      const missing = await makeStudioWithSetting(
        JSON.stringify({ "private-folder": missingPath }),
      );
      const missingRes = await missing.studio.run([
        "meme",
        "reaction",
        "plan",
        missing.meme.run,
        "--from",
        "recipient",
        "--as",
        "loved",
      ]);
      expect(missingRes.causeCode).toBe("DOMAIN_REACTION_FOLDER");
      expect(missingRes.message).toContain("missing");
      expect(existsSync(missingPath)).toBe(false);

      const filePath = join(base, "not-a-folder");
      writeFileSync(filePath, "plain file");
      const fileCase = await makeStudioWithSetting(
        JSON.stringify({ "private-folder": filePath }),
      );
      const fileRes = await fileCase.studio.run([
        "meme",
        "reaction",
        "plan",
        fileCase.meme.run,
        "--from",
        "recipient",
        "--as",
        "loved",
      ]);
      expect(fileRes.causeCode).toBe("DOMAIN_REACTION_FOLDER");
      expect(fileRes.message).toContain("not a folder");
      expect(readFileSync(filePath, "utf8")).toBe("plain file");

      const lockedPath = join(base, "locked-folder");
      mkdirSync(lockedPath);
      chmodSync(lockedPath, 0o000);
      let lockedMsg = "";
      try {
        const lockedCase = await makeStudioWithSetting(
          JSON.stringify({ "private-folder": lockedPath }),
        );
        const lockedRes = await lockedCase.studio.run([
          "meme",
          "reaction",
          "plan",
          lockedCase.meme.run,
          "--from",
          "recipient",
          "--as",
          "loved",
        ]);
        expect(lockedRes.causeCode).toBe("DOMAIN_REACTION_FOLDER");
        expect(lockedRes.message).toContain("EACCES");
        lockedMsg = lockedRes.message;
      } finally {
        chmodSync(lockedPath, 0o700);
      }

      const damaged = await makeStudioWithSetting("{not valid json");
      const damagedRes = await damaged.studio.run([
        "meme",
        "reaction",
        "plan",
        damaged.meme.run,
        "--from",
        "recipient",
        "--as",
        "loved",
      ]);
      expect(damagedRes.causeCode).toBe("DOMAIN_REACTION_FOLDER");
      expect(damagedRes.message).toContain("not UTF-8 JSON");
      expect(damagedRes.message).toContain("Rewrite");
      const damagedBrief = await damaged.studio.run([
        "meme",
        "brief",
        "--archetype",
        "dry-wit",
      ]);
      expect(damagedBrief.causeCode).toBe("SUCCESS_UNCHANGED");
      expect(fieldIn(damagedBrief.data, "reactions")).toMatchObject({
        status: "setting-unusable",
      });

      const badValue = await makeStudioWithSetting(
        JSON.stringify({ "private-folder": "~/relative-like" }),
      );
      const badValueRes = await badValue.studio.run([
        "meme",
        "reaction",
        "plan",
        badValue.meme.run,
        "--from",
        "recipient",
        "--as",
        "loved",
      ]);
      expect(badValueRes.causeCode).toBe("DOMAIN_REACTION_FOLDER");
      expect(badValueRes.message).toContain("absolute");
      expect(badValueRes.message).toContain("/path/to/private-studio");
      const badValueBrief = await badValue.studio.run([
        "meme",
        "brief",
        "--archetype",
        "dry-wit",
      ]);
      expect(badValueBrief.causeCode).toBe("SUCCESS_UNCHANGED");
      expect(fieldIn(badValueBrief.data, "reactions")).toMatchObject({
        status: "setting-unusable",
      });

      const messages = new Set([
        notSetRes.message,
        missingRes.message,
        fileRes.message,
        lockedMsg,
        damagedRes.message,
        badValueRes.message,
      ]);
      expect(messages.size).toBe(6);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("Promise 6: changing private-folder between Plan and yes writes nothing in either folder", async () => {
    const folderA = testFolder("acs-private-p6-a-");
    const folderB = testFolder("acs-private-p6-b-");
    try {
      const studio = skeleton();
      const meme = await makeFinalMeme(studio, "Folder switch crab");
      mkdirSync(studio.stateRoot, { recursive: true });
      const settingsPath = join(studio.stateRoot, "settings.json");
      writeFileSync(
        settingsPath,
        JSON.stringify({ "private-folder": folderA }),
      );

      const plan = await studio.run([
        "meme",
        "reaction",
        "plan",
        meme.run,
        "--from",
        "recipient",
        "--as",
        "loved",
        "--words",
        "planned for folder A",
      ]);
      expect(plan.causeCode, plan.message).toBe("SUCCESS_UNCHANGED");
      const yesCmd = stringListIn(plan.data, "yesCommand");

      writeFileSync(
        settingsPath,
        JSON.stringify({ "private-folder": folderB }),
      );

      const refused = await studio.run(yesCmd);
      expect(refused.causeCode).toBe("DOMAIN_YES_MISMATCH");
      expect(existsSync(join(folderA, "reactions"))).toBe(false);
      expect(existsSync(join(folderB, "reactions"))).toBe(false);

      let calls = 0;
      const raceStudio = skeleton({
        privateFolder: () => {
          calls += 1;
          return { status: "set", path: calls <= 2 ? folderA : folderB };
        },
      });
      const raceMeme = await makeFinalMeme(raceStudio, "In-tx switch crab");
      calls = 0;
      const racePlan = await raceStudio.run([
        "meme",
        "reaction",
        "plan",
        raceMeme.run,
        "--from",
        "recipient",
        "--as",
        "loved",
      ]);
      expect(racePlan.causeCode, racePlan.message).toBe("SUCCESS_UNCHANGED");
      const raceRefused = await raceStudio.run(
        stringListIn(racePlan.data, "yesCommand"),
      );
      expect(raceRefused.causeCode).toBe("DOMAIN_YES_MISMATCH");
      expect(calls).toBe(3);
      expect(existsSync(join(folderA, "reactions"))).toBe(false);
      expect(existsSync(join(folderB, "reactions"))).toBe(false);
    } finally {
      rmSync(folderA, { recursive: true, force: true });
      rmSync(folderB, { recursive: true, force: true });
    }
  });

  test("Promise 8: Setup preserves an existing or unknown private-folder value byte for byte", async () => {
    const colour: Question = {
      setting: "made-up-colour",
      text: "Which made-up-colour should the made-up check use?",
      allowed: "red or blue",
      secret: false,
      parse: (value) =>
        value === "red" || value === "blue"
          ? { ok: true, value }
          : { ok: false, cause: "not red or blue" },
    };
    let root = "";
    const check = (): readonly Check[] => [
      {
        id: "tools.pinned",
        requires: [],
        settings: [colour.setting],
        look: () => {
          const file = join(root, "settings.json");
          const stored: unknown = existsSync(file)
            ? JSON.parse(readFileSync(file, "utf8"))
            : undefined;
          return Promise.resolve(
            fieldOf(stored, colour.setting) === undefined
              ? {
                  status: "fail",
                  cause: "made-up-colour not set.",
                  repair: {
                    applicability: "setup",
                    action: "run agent-content-studio setup",
                  },
                }
              : {
                  status: "pass",
                  cause: "made-up-colour is set.",
                  repair: null,
                },
          );
        },
      },
    ];
    const studio = skeleton({
      checks: check,
      questions: [colour],
      prompt: { terminal: false, ask: () => Promise.resolve(undefined) },
    });
    root = studio.stateRoot;
    mkdirSync(studio.stateRoot, { recursive: true });
    const exactPrivateValue = "/made-up/kept private/folder-exact";
    writeFileSync(
      join(studio.stateRoot, "settings.json"),
      JSON.stringify({ "private-folder": exactPrivateValue }),
    );

    const ran = await studio.run([
      "setup",
      "--no-input",
      "--made-up-colour",
      "blue",
    ]);
    expect(ran.causeCode, ran.message).toBe("SUCCESS_COMPLETED");
    const after: unknown = JSON.parse(
      readFileSync(join(studio.stateRoot, "settings.json"), "utf8"),
    );
    expect(fieldOf(after, "made-up-colour")).toBe("blue");
    expect(fieldOf(after, "private-folder")).toBe(exactPrivateValue);
  });
});
