import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import beachDayPack from "../packs/beach-day@1.json" with { type: "json" };
import { builtInPacks } from "../src/commands/settings.ts";
import { setTestSpendingCap } from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";

const secretSubject = "zephyrwaltz";

function fieldIn(value: unknown, key: string): unknown {
  return Reflect.get(Object(value), key);
}

function writeUserSettings(stateRoot: string, raw: string): void {
  mkdirSync(stateRoot, { recursive: true });
  writeFileSync(join(stateRoot, "settings.json"), raw);
}

function writeNamedConcept(
  studio: ReturnType<typeof skeleton>,
  name: string,
  concept: unknown,
): string {
  const path = join(studio.home, name);
  writeFileSync(path, JSON.stringify(concept));
  return path;
}

describe("multi-choice off-limits Plan answers and exact messages", () => {
  test("three-choice Plan joins user and Pack lists, pins exact offLimits and message for match on choice 2 and unreadable user list with Pack match on choice 3", async () => {
    const packSubject = "sunburn";
    const packsWithOffLimits = builtInPacks.map((pack) =>
      pack === beachDayPack
        ? {
            ...beachDayPack,
            settings: {
              ...beachDayPack.settings,
              "off-limits": [packSubject],
            },
          }
        : pack,
    );
    const baseA = {
      caption: "Low tide, high hopes.",
      scene: "A crab watches a tiny puddle on a wide beach.",
      size: "1024x1536",
      items: { characters: ["crab"] },
    } as const;
    const baseB = {
      caption: "The picnic had too much sun. It was toast.",
      scene: "A crab watches a slice of toast on a towel under an umbrella.",
      size: "1024x1024",
      items: { characters: ["crab"], props: ["beach-umbrella"] },
    } as const;
    const baseC = {
      caption: "Shade sold separately.",
      scene: "A crab sits beside a closed umbrella on bright sand.",
      size: "1536x1024",
      items: { characters: ["crab"], props: ["beach-umbrella"] },
      new: true,
    } as const;

    const joined = skeleton({ packs: packsWithOffLimits });
    writeUserSettings(
      joined.stateRoot,
      JSON.stringify({ "off-limits": [secretSubject] }),
    );
    await setTestSpendingCap(joined.stateRoot);
    const c1 = writeNamedConcept(joined, "c1.json", baseA);
    const c2 = writeNamedConcept(joined, "c2.json", {
      ...baseB,
      caption: `Too much ${secretSubject}. It was toast.`,
      scene: `A crab with ${packSubject} on a towel.`,
    });
    const c3 = writeNamedConcept(joined, "c3.json", baseC);
    const choiceTwoPlan = await joined.run([
      "meme",
      "make",
      "plan",
      "--concept",
      c1,
      "--concept",
      c2,
      "--concept",
      c3,
      "--archetype",
      "beach-ink",
    ]);
    expect(choiceTwoPlan.causeCode).toBe("SUCCESS_UNCHANGED");
    const choiceTwoList = fieldIn(choiceTwoPlan.data, "choices");
    if (!Array.isArray(choiceTwoList)) throw new Error("Expected choices.");
    expect(choiceTwoList.map((entry) => fieldIn(entry, "offLimits"))).toEqual([
      { status: "no-match" },
      { status: "match", fields: ["caption", "scene"] },
      { status: "no-match" },
    ]);
    expect(choiceTwoPlan.message).toBe(
      `Plan: 3 choices (fake-image-studio): 1. "${baseA.caption}" (estimated cost: 7 US cents); 2. "Too much ${secretSubject}. It was toast." (estimated cost: 5 US cents); 3. "${baseC.caption}" [new] (estimated cost: 6 US cents). No Lens was picked, so the joke was not checked. Warning: choice 2 touches a subject on the off-limits list (in caption, scene); you decide whether to pick it. Pick one by running that choice's yesCommand; nothing is made or sent before that, and only the picked one is asked for.`,
    );

    const bothDirections = skeleton({ packs: packsWithOffLimits });
    writeUserSettings(
      bothDirections.stateRoot,
      JSON.stringify({ "off-limits": [secretSubject] }),
    );
    const packOnlyPath = writeNamedConcept(bothDirections, "pack-only.json", {
      ...baseA,
      scene: `A crab with ${packSubject} on dry sand.`,
    });
    const userOnlyPath = writeNamedConcept(bothDirections, "user-only.json", {
      ...baseB,
      caption: `Looking for ${secretSubject} today.`,
    });
    const neitherPath = writeNamedConcept(
      bothDirections,
      "neither.json",
      baseC,
    );
    const bothPlan = await bothDirections.run([
      "meme",
      "make",
      "plan",
      "--concept",
      packOnlyPath,
      "--concept",
      userOnlyPath,
      "--concept",
      neitherPath,
      "--archetype",
      "beach-ink",
    ]);
    expect(bothPlan.causeCode).toBe("SUCCESS_UNCHANGED");
    const bothChoices = fieldIn(bothPlan.data, "choices");
    if (!Array.isArray(bothChoices)) throw new Error("Expected choices.");
    expect(bothChoices.map((entry) => fieldIn(entry, "offLimits"))).toEqual([
      { status: "match", fields: ["scene"] },
      { status: "match", fields: ["caption"] },
      { status: "no-match" },
    ]);

    const allClean = skeleton({ packs: packsWithOffLimits });
    writeUserSettings(
      allClean.stateRoot,
      JSON.stringify({ "off-limits": [secretSubject] }),
    );
    await setTestSpendingCap(allClean.stateRoot);
    const clean1 = writeNamedConcept(allClean, "clean1.json", baseA);
    const clean2 = writeNamedConcept(allClean, "clean2.json", baseC);
    const cleanPlan = await allClean.run([
      "meme",
      "make",
      "plan",
      "--concept",
      clean1,
      "--concept",
      clean2,
      "--archetype",
      "beach-ink",
    ]);
    expect(cleanPlan.causeCode).toBe("SUCCESS_UNCHANGED");
    expect(cleanPlan.message).toBe(
      `Plan: 2 choices (fake-image-studio): 1. "${baseA.caption}" (estimated cost: 7 US cents); 2. "${baseC.caption}" [new] (estimated cost: 6 US cents). No Lens was picked, so the joke was not checked. No subject on the off-limits list was found. Pick one by running that choice's yesCommand; nothing is made or sent before that, and only the picked one is asked for.`,
    );

    const brokenUser = skeleton({ packs: packsWithOffLimits });
    writeUserSettings(brokenUser.stateRoot, "{broken");
    await setTestSpendingCap(brokenUser.stateRoot);
    const settingsPath = join(brokenUser.stateRoot, "settings.json");
    const b1 = writeNamedConcept(brokenUser, "b1.json", baseA);
    const b2 = writeNamedConcept(brokenUser, "b2.json", baseB);
    const b3 = writeNamedConcept(brokenUser, "b3.json", {
      ...baseC,
      scene: `A crab with ${packSubject} beside an umbrella.`,
    });
    const brokenPlan = await brokenUser.run([
      "meme",
      "make",
      "plan",
      "--concept",
      b1,
      "--concept",
      b2,
      "--concept",
      b3,
      "--archetype",
      "beach-ink",
    ]);
    expect(brokenPlan.causeCode).toBe("SUCCESS_UNCHANGED");
    const brokenChoices = fieldIn(brokenPlan.data, "choices");
    if (!Array.isArray(brokenChoices)) throw new Error("Expected choices.");
    const expectedReason = "the user Settings file is not UTF-8 JSON";
    expect(brokenChoices.map((entry) => fieldIn(entry, "offLimits"))).toEqual([
      {
        status: "not-checked",
        path: settingsPath,
        reason: expectedReason,
        fields: [],
      },
      {
        status: "not-checked",
        path: settingsPath,
        reason: expectedReason,
        fields: [],
      },
      {
        status: "not-checked",
        path: settingsPath,
        reason: expectedReason,
        fields: ["scene"],
      },
    ]);
    expect(brokenPlan.message).toBe(
      `Plan: 3 choices (fake-image-studio): 1. "${baseA.caption}" (estimated cost: 7 US cents); 2. "${baseB.caption}" (estimated cost: 5 US cents); 3. "${baseC.caption}" [new] (estimated cost: 6 US cents). No Lens was picked, so the joke was not checked. Off-limits list was not checked (${expectedReason}); repair ${settingsPath}. Warning: choice 3 touches a subject on a Pack off-limits list (in scene); you decide whether to pick it. Pick one by running that choice's yesCommand; nothing is made or sent before that, and only the picked one is asked for.`,
    );
  });
});
