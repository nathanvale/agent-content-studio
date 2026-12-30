import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import beachDayPack from "../packs/beach-day@1.json" with { type: "json" };
import { builtInPacks } from "../src/commands/settings.ts";
import { writeSettings } from "../src/commands/setup-settings.ts";
import { findSubjectLeak } from "./off-limits-plan.test.ts";
import { planMeme, setTestSpendingCap } from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";

const secretSubject = "zephyrwaltz";

function fieldIn(value: unknown, key: string): unknown {
  return Reflect.get(Object(value), key);
}

function stripPaths(text: string, paths: readonly string[]): string {
  const ordered = [...new Set(paths.filter((path) => path !== ""))].toSorted(
    (left, right) => right.length - left.length,
  );
  let cleaned = text;
  for (const path of ordered) cleaned = cleaned.replaceAll(path, "<path>");
  return cleaned;
}

function offLimitsPrivacyText(
  offLimits: unknown,
  message: string,
  paths: readonly string[],
): string {
  const answerPath = fieldIn(offLimits, "path");
  const allPaths =
    typeof answerPath === "string" ? [...paths, answerPath] : paths;
  const answerText = stripPaths(JSON.stringify(offLimits), allPaths);
  const sentences = stripPaths(message, allPaths)
    .split(/(?<=\.)\s+/)
    .filter((sentence) => /off-limits/i.test(sentence));
  if (sentences.length === 0)
    throw new Error(`Expected an off-limits sentence in: ${message}`);
  return `${answerText}\n${sentences.join("\n")}`;
}

function writeUserSettings(stateRoot: string, raw: string): string {
  mkdirSync(stateRoot, { recursive: true });
  const path = join(stateRoot, "settings.json");
  writeFileSync(path, raw);
  return path;
}

const plainConcept = {
  caption: "Low tide, high hopes.",
  scene: "A crab watches a tiny puddle on a wide beach.",
  size: "1024x1536",
} as const;

const cleanLensConcept = {
  caption: "The picnic had too much sun. It was toast.",
  scene: "A crab with sunburn on a towel.",
  size: "1024x1536",
  why: "Toast means finished and also a real slice of toast.",
  items: { characters: ["crab"], props: ["beach-umbrella"] },
  joke: {
    claims: "The picnic ended early in the heat.",
    shows: "A real slice of toast relaxing on a beach towel.",
    target: ["situation"],
    benign: "Nothing is harmed except an overheated picnic.",
    wordplay: {
      phrase: "It was toast",
      obvious: "the picnic was finished",
      surprise: "a real slice of toast",
    },
  },
} as const;

describe("off-limits states, limits, privacy, Setup preservation, and meme brief", () => {
  test("handles missing file, missing setting, limits 100/101 and 200/201, unreadable/linked/invalid files, and Pack match with not-checked", async () => {
    const noFile = skeleton();
    const noFilePlan = await planMeme(noFile, plainConcept);
    expect(fieldIn(noFilePlan.plan.data, "offLimits")).toEqual({
      status: "not-set",
    });
    expect(noFilePlan.plan.message).toContain(
      "No off-limits list is set, so nothing was checked against one.",
    );

    const noSetting = skeleton();
    writeUserSettings(
      noSetting.stateRoot,
      JSON.stringify({ "keep-folder": "folder-1" }),
    );
    const noSettingPlan = await planMeme(noSetting, plainConcept);
    expect(fieldIn(noSettingPlan.plan.data, "offLimits")).toEqual({
      status: "not-set",
    });
    expect(noSettingPlan.plan.message).toContain(
      "No off-limits list is set, so nothing was checked against one.",
    );

    const atLimits = skeleton({ stateFolder: "run-200" });
    const subjects200 = Array.from({ length: 200 }, (_, index) =>
      index === 0 ? "x".repeat(100) : `${secretSubject}${String(index)}`,
    );
    writeUserSettings(
      atLimits.stateRoot,
      JSON.stringify({ "off-limits": subjects200 }),
    );
    const run200Folder = join(atLimits.home, "run-200");
    mkdirSync(run200Folder, { recursive: true });
    const run200Concept = join(run200Folder, "concept.json");
    writeFileSync(run200Concept, JSON.stringify(plainConcept));
    const atLimitsPlanResult = await atLimits.run([
      "meme",
      "make",
      "plan",
      "--concept",
      run200Concept,
    ]);
    expect(atLimitsPlanResult.causeCode).toBe("SUCCESS_UNCHANGED");
    expect(fieldIn(atLimitsPlanResult.data, "offLimits")).toEqual({
      status: "no-match",
    });
    expect(atLimitsPlanResult.message).toContain(
      "No subject on the off-limits list was found.",
    );
    expect(
      findSubjectLeak(secretSubject, atLimits.outputs, atLimits.stateRoot),
    ).toEqual([]);
    expect(
      offLimitsPrivacyText(
        fieldIn(atLimitsPlanResult.data, "offLimits"),
        atLimitsPlanResult.message,
        [atLimits.stateRoot, atLimits.home],
      ),
    ).not.toContain("200");

    const invalidCases: readonly {
      readonly label: string;
      readonly setup: (stateRoot: string) => void;
    }[] = [
      {
        label: "bad JSON",
        setup: (root) => {
          writeUserSettings(root, `{"off-limits": ["${secretSubject}"`);
        },
      },
      {
        label: "non-object JSON",
        setup: (root) => {
          writeUserSettings(root, JSON.stringify([secretSubject]));
        },
      },
      {
        label: "wrong type string",
        setup: (root) => {
          writeUserSettings(
            root,
            JSON.stringify({ "off-limits": secretSubject }),
          );
        },
      },
      {
        label: "empty list",
        setup: (root) => {
          writeUserSettings(root, JSON.stringify({ "off-limits": [] }));
        },
      },
      {
        label: "entry over 100 chars",
        setup: (root) => {
          writeUserSettings(
            root,
            JSON.stringify({
              "off-limits": [`${secretSubject}${"a".repeat(90)}`],
            }),
          );
        },
      },
      {
        label: "201 entries",
        setup: (root) => {
          writeUserSettings(
            root,
            JSON.stringify({
              "off-limits": Array.from(
                { length: 201 },
                (_, i) => `${secretSubject}${String(i)}`,
              ),
            }),
          );
        },
      },
      {
        label: "only an emoji",
        setup: (root) => {
          writeUserSettings(
            root,
            JSON.stringify({ "off-limits": ["\ud83c\udf5e"] }),
          );
        },
      },
      {
        label: "only punctuation",
        setup: (root) => {
          writeUserSettings(root, JSON.stringify({ "off-limits": ["... !"] }));
        },
      },
      {
        label: "good entry beside bad entry",
        setup: (root) => {
          writeUserSettings(
            root,
            JSON.stringify({ "off-limits": [secretSubject, "!!!"] }),
          );
        },
      },
      {
        label: "symbolic link",
        setup: (root) => {
          mkdirSync(root, { recursive: true });
          const target = join(root, "real-settings.json");
          writeFileSync(
            target,
            JSON.stringify({ "off-limits": [secretSubject] }),
          );
          symlinkSync(target, join(root, "settings.json"));
        },
      },
    ];

    for (const entry of invalidCases) {
      const studio = skeleton({ stateFolder: "run-201" });
      entry.setup(studio.stateRoot);
      const { plan, yes } = await planMeme(studio, plainConcept);
      const offLimits = fieldIn(plan.data, "offLimits");
      expect(fieldIn(offLimits, "status"), entry.label).toBe("not-checked");
      expect(plan.message, entry.label).toContain("settings.json");
      expect(plan.message, entry.label).not.toContain(secretSubject);
      expect(plan.message, entry.label).not.toContain("\ud83c\udf5e");
      expect(plan.message, entry.label).not.toContain("...");
      expect(plan.message, entry.label).not.toContain("!!!");
      expect(
        offLimitsPrivacyText(offLimits, plan.message, [
          studio.stateRoot,
          studio.home,
        ]),
        entry.label,
      ).not.toContain("201");
      expect(
        findSubjectLeak(secretSubject, studio.outputs, studio.stateRoot),
        entry.label,
      ).toEqual([]);
      await setTestSpendingCap(studio.stateRoot);
      expect(await studio.run(yes)).toMatchObject({
        causeCode: "SUCCESS_COMPLETED",
      });
    }

    const noPerm = skeleton();
    const lockedPath = writeUserSettings(
      noPerm.stateRoot,
      JSON.stringify({ "off-limits": [secretSubject] }),
    );
    chmodSync(lockedPath, 0o000);
    try {
      const { plan } = await planMeme(noPerm, plainConcept);
      expect(fieldIn(fieldIn(plan.data, "offLimits"), "status")).toBe(
        "not-checked",
      );
      expect(plan.message).toContain("settings.json");
      expect(
        findSubjectLeak(secretSubject, noPerm.outputs, noPerm.stateRoot),
      ).toEqual([]);
    } finally {
      chmodSync(lockedPath, 0o600);
    }

    const packAndBrokenUser = skeleton({
      packs: builtInPacks.map((pack) =>
        pack === beachDayPack
          ? {
              ...beachDayPack,
              settings: { ...beachDayPack.settings, "off-limits": ["sunburn"] },
            }
          : pack,
      ),
    });
    writeUserSettings(packAndBrokenUser.stateRoot, "{broken");
    const both = await planMeme(packAndBrokenUser, cleanLensConcept, [
      "--archetype",
      "dry-pun",
      "--archetype",
      "beach-ink",
    ]);
    expect(fieldIn(both.plan.data, "offLimits")).toMatchObject({
      status: "not-checked",
      fields: ["scene"],
    });
    expect(both.plan.message).toContain("not checked");
    expect(both.plan.message).toContain("scene");

    const reasons: unknown[] = [];
    for (const badList of [
      [""],
      [secretSubject, "!!!"],
      Array.from({ length: 201 }, (_, i) => `${secretSubject}${String(i)}`),
    ]) {
      const studio = skeleton();
      writeUserSettings(
        studio.stateRoot,
        JSON.stringify({ "off-limits": badList }),
      );
      const { plan } = await planMeme(studio, plainConcept);
      const reason = fieldIn(fieldIn(plan.data, "offLimits"), "reason");
      expect(reason).toContain("letter or number");
      reasons.push(reason);
    }
    expect(reasons[0]).toBe(reasons[1]);
    expect(reasons[1]).toBe(reasons[2]);
  });

  test("Setup preserves off-limits untouched when writing another Setting", () => {
    const studio = skeleton();
    const subjects = [secretSubject, "another-private-topic"];
    const settingsPath = writeUserSettings(
      studio.stateRoot,
      JSON.stringify({ "off-limits": subjects }),
    );
    const saved = writeSettings(
      studio.stateRoot,
      () => new Map([["keep-folder", "folder-123"]]),
    );
    expect(saved).toEqual({ kind: "saved" });
    const parsed: unknown = JSON.parse(readFileSync(settingsPath, "utf8"));
    expect(fieldIn(parsed, "off-limits")).toEqual(subjects);
    expect(fieldIn(parsed, "keep-folder")).toBe("folder-123");
  });

  test("meme brief says to pass every file to one meme make plan and reports off-limits set, not-set, or not-readable", async () => {
    const unset = skeleton();
    const unsetBrief = await unset.run([
      "meme",
      "brief",
      "--archetype",
      "dry-wit",
    ]);
    expect(unsetBrief.causeCode).toBe("SUCCESS_UNCHANGED");
    expect(unsetBrief.message).toContain("meme make plan");
    expect(fieldIn(unsetBrief.data, "offLimits")).toEqual({
      status: "not-set",
    });

    const withList = skeleton();
    writeUserSettings(
      withList.stateRoot,
      JSON.stringify({ "off-limits": [secretSubject] }),
    );
    const setBrief = await withList.run([
      "meme",
      "brief",
      "--archetype",
      "dry-wit",
    ]);
    expect(setBrief.causeCode).toBe("SUCCESS_UNCHANGED");
    expect(fieldIn(setBrief.data, "offLimits")).toEqual({ status: "set" });
    expect(
      findSubjectLeak(secretSubject, withList.outputs, withList.stateRoot),
    ).toEqual([]);

    const broken = skeleton();
    writeUserSettings(broken.stateRoot, `{"off-limits": ["${secretSubject}"`);
    const brokenBrief = await broken.run([
      "meme",
      "brief",
      "--archetype",
      "dry-wit",
    ]);
    expect(brokenBrief.causeCode).toBe("SUCCESS_UNCHANGED");
    expect(fieldIn(fieldIn(brokenBrief.data, "offLimits"), "status")).toBe(
      "not-readable",
    );
    expect(brokenBrief.message).toContain("settings.json");
    expect(
      findSubjectLeak(secretSubject, broken.outputs, broken.stateRoot),
    ).toEqual([]);

    const packOnlyBriefStudio = skeleton({
      packs: builtInPacks.map((pack) =>
        pack === beachDayPack
          ? {
              ...beachDayPack,
              settings: { ...beachDayPack.settings, "off-limits": ["sunburn"] },
            }
          : pack,
      ),
    });
    const packOnlyBrief = await packOnlyBriefStudio.run([
      "meme",
      "brief",
      "--archetype",
      "dry-wit",
      "--archetype",
      "beach-ink",
    ]);
    expect(packOnlyBrief.causeCode).toBe("SUCCESS_UNCHANGED");
    expect(fieldIn(packOnlyBrief.data, "offLimits")).toEqual({ status: "set" });
    expect(packOnlyBrief.message).toContain("An off-limits list is set.");
  });

  test("off-limits digit privacy check catches a planted count in the reason and ignores digits in paths", () => {
    const run200Folder = join("workspace", "run-200");
    const settingsPath = join(run200Folder, "settings.json");
    const planted = offLimitsPrivacyText(
      {
        status: "not-checked",
        path: settingsPath,
        reason: "off-limits list has 201 entries",
        fields: [],
      },
      `Plan: Run run-test-1 asks fake-image-studio. Off-limits list was not checked (off-limits list has 201 entries); repair ${settingsPath}. Nothing is sent.`,
      [run200Folder],
    );
    expect(planted).toContain("201");
    expect(planted).not.toContain("200");
  });
});
