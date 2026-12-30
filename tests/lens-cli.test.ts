import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createPictureBytes } from "./support/picture-bytes.ts";
import { textIn } from "./support/meme.ts";
import { testFolder } from "./support/test-folder.ts";

const sourceCli = resolve(import.meta.dir, "../src/cli.ts");
const bundleCli = resolve(import.meta.dir, "../dist/agent-content-studio.mjs");

const journeyConcept = {
  caption: "The picnic had too much sun. It was toast.",
  scene: "A crab watches a slice of toast on a towel under an umbrella.",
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

function fieldIn(value: unknown, key: string): unknown {
  return Reflect.get(Object(value), key);
}

function stringListIn(value: unknown, key: string): readonly string[] {
  const found = fieldIn(value, key);
  if (!Array.isArray(found)) throw new Error(`Expected array at ${key}.`);
  return found.map(String);
}

function invokeJson(entry: string, home: string, ...argv: readonly string[]) {
  const ran = Bun.spawnSync([process.execPath, entry, ...argv, "--json"], {
    cwd: home,
    env: {
      ...process.env,
      HOME: home,
      XDG_STATE_HOME: join(home, "state"),
      XDG_CONFIG_HOME: join(home, "config"),
      XDG_CACHE_HOME: join(home, "cache"),
      NO_COLOR: "1",
    },
    stdout: "pipe",
    stderr: "pipe",
    timeout: 20_000,
  });
  const stdout = ran.stdout.toString();
  const stderr = ran.stderr.toString();
  const raw: unknown = JSON.parse(stdout);
  const result: unknown = Reflect.get(Object(raw), "result");
  return {
    exitCode: ran.exitCode,
    stderr,
    message: textIn(raw, "message"),
    causeCode: textIn(result, "causeCode"),
    data: fieldIn(result, "data"),
  };
}

function briefWithPlaceholderHome(brief: unknown, home: string): unknown {
  expect(textIn(fieldIn(brief, "reactions"), "path")).toBe(
    join(home, "state", "agent-content-studio", "settings.json"),
  );
  return JSON.parse(
    JSON.stringify(brief).replaceAll(
      JSON.stringify(home).slice(1, -1),
      "/test-home",
    ),
  );
}

describe("subprocess journey through src/cli.ts and dist/agent-content-studio.mjs", () => {
  const expectedPrompt = [
    "A crab watches a slice of toast on a towel under an umbrella.",
    "Style: thin black ink lines, flat pale colours, cream background. Image 1 shows this style.",
    "Character: small red crab with one big claw.",
    "Prop: red and white striped beach umbrella. Image 2 shows it.",
  ].join("\n");

  function runLensJourney(entry: string, prefix: string) {
    const home = testFolder(prefix);
    const brief = invokeJson(
      entry,
      home,
      "meme",
      "brief",
      "--archetype",
      "dry-pun",
      "--archetype",
      "beach-ink",
    );
    expect({ exitCode: brief.exitCode, stderr: brief.stderr }).toEqual({
      exitCode: 0,
      stderr: "",
    });
    expect(brief.causeCode).toBe("SUCCESS_UNCHANGED");

    const conceptPath = join(home, "concept.json");
    writeFileSync(conceptPath, JSON.stringify(journeyConcept));

    const planned = invokeJson(
      entry,
      home,
      "meme",
      "make",
      "plan",
      "--concept",
      "concept.json",
      "--archetype",
      "dry-pun",
      "--archetype",
      "beach-ink",
      "--made-with",
      "a drawing app",
      "--source-type",
      "digitalCreation",
    );
    expect({ exitCode: planned.exitCode, stderr: planned.stderr }).toEqual({
      exitCode: 0,
      stderr: "",
    });
    expect(planned.causeCode).toBe("SUCCESS_UNCHANGED");
    const finishedPrompt = textIn(planned.data, "finishedPrompt");
    expect(finishedPrompt).toBe(expectedPrompt);
    expect(finishedPrompt).not.toContain("Kafka");
    expect(finishedPrompt).not.toContain("Tollbooth");
    expect(finishedPrompt).not.toContain("stubborn little beachgoer");
    expect(finishedPrompt).not.toContain("It was toast");
    expect(finishedPrompt).not.toContain(journeyConcept.caption);

    const run = textIn(planned.data, "run");
    const handInPath = textIn(planned.data, "path");
    const yesCommand = stringListIn(planned.data, "yesCommand");

    const waiting = invokeJson(entry, home, ...yesCommand);
    expect(waiting.exitCode, waiting.message).toBe(3);
    expect(waiting.causeCode).toBe("DOMAIN_IMAGE_WAITING");

    writeFileSync(
      handInPath,
      createPictureBytes({
        width: 12,
        height: 12,
        colorType: 2,
        bitDepth: 8,
        interlace: 0,
        seed: 42,
      }),
    );

    const made = invokeJson(entry, home, ...yesCommand);
    expect(
      {
        exitCode: made.exitCode,
        causeCode: made.causeCode,
        stderr: made.stderr,
      },
      made.message,
    ).toEqual({
      exitCode: 0,
      causeCode: "SUCCESS_COMPLETED",
      stderr: "",
    });

    const promotePlan = invokeJson(
      entry,
      home,
      "artifact",
      "promote",
      "plan",
      `art-${run}`,
    );
    expect(promotePlan.causeCode).toBe("SUCCESS_UNCHANGED");

    return {
      brief: briefWithPlaceholderHome(brief.data, home),
      normalizedPlan: {
        caption: fieldIn(planned.data, "caption"),
        scene: fieldIn(planned.data, "scene"),
        finishedPrompt,
        size: fieldIn(planned.data, "size"),
        quality: fieldIn(planned.data, "quality"),
        archetypes: fieldIn(planned.data, "archetypes"),
        packs: fieldIn(planned.data, "packs"),
        style: fieldIn(planned.data, "style"),
        items: fieldIn(planned.data, "items"),
        references: fieldIn(planned.data, "references"),
        joke: fieldIn(planned.data, "joke"),
        why: fieldIn(planned.data, "why"),
        madeWith: fieldIn(planned.data, "madeWith"),
        digitalSourceType: fieldIn(planned.data, "digitalSourceType"),
        cost: fieldIn(planned.data, "cost"),
      },
    };
  }

  test("source CLI and built bundle run the full Lens journey and produce equal Plans apart from Run key and path", () => {
    const fromSource = runLensJourney(sourceCli, "lens-src-");
    const fromBundle = runLensJourney(bundleCli, "lens-dist-");
    expect(fromBundle.brief).toEqual(fromSource.brief);
    expect(fromBundle.normalizedPlan).toEqual(fromSource.normalizedPlan);
  });

  test("source CLI and built bundle complete brief, plan, make and promote plan when the PNG is already saved", () => {
    const runImmediate = (entry: string, prefix: string) => {
      const home = testFolder(prefix);
      const brief = invokeJson(
        entry,
        home,
        "meme",
        "brief",
        "--archetype",
        "dry-pun",
        "--archetype",
        "beach-ink",
      );
      expect(brief.causeCode).toBe("SUCCESS_UNCHANGED");
      writeFileSync(join(home, "concept.json"), JSON.stringify(journeyConcept));
      const planned = invokeJson(
        entry,
        home,
        "meme",
        "make",
        "plan",
        "--concept",
        "concept.json",
        "--archetype",
        "dry-pun",
        "--archetype",
        "beach-ink",
        "--made-with",
        "a drawing app",
        "--source-type",
        "digitalCreation",
      );
      expect(planned.causeCode).toBe("SUCCESS_UNCHANGED");
      expect(textIn(planned.data, "finishedPrompt")).toBe(expectedPrompt);
      const run = textIn(planned.data, "run");
      const handInPath = textIn(planned.data, "path");
      const yesCommand = stringListIn(planned.data, "yesCommand");
      mkdirSync(join(home, "state", "agent-content-studio", "hand-in"), {
        recursive: true,
      });
      writeFileSync(
        handInPath,
        createPictureBytes({
          width: 12,
          height: 12,
          colorType: 2,
          bitDepth: 8,
          interlace: 0,
          seed: 42,
        }),
      );
      const made = invokeJson(entry, home, ...yesCommand);
      expect(made.causeCode, made.message).toBe("SUCCESS_COMPLETED");
      const promotePlan = invokeJson(
        entry,
        home,
        "artifact",
        "promote",
        "plan",
        `art-${run}`,
      );
      expect(promotePlan.causeCode).toBe("SUCCESS_UNCHANGED");
      return {
        brief: briefWithPlaceholderHome(brief.data, home),
        finishedPrompt: textIn(planned.data, "finishedPrompt"),
        joke: fieldIn(planned.data, "joke"),
        why: fieldIn(planned.data, "why"),
      };
    };
    const fromSource = runImmediate(sourceCli, "lens-imm-src-");
    const fromBundle = runImmediate(bundleCli, "lens-imm-dist-");
    expect(fromBundle).toEqual(fromSource);
  });
});
