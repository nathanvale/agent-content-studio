import { describe, expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { textIn } from "./support/meme.ts";
import { createPictureBytes } from "./support/picture-bytes.ts";
import { testFolder } from "./support/test-folder.ts";

const sourceCli = resolve(import.meta.dir, "../src/cli.ts");
const bundleCli = resolve(import.meta.dir, "../dist/agent-content-studio.mjs");

const choiceConcepts = [
  {
    caption: "The towel claimed the sand. It was toast.",
    scene: "A crab puts a beach towel over a slice of toast.",
    size: "1024x1536",
    why: "Toast means finished and also a real slice of toast.",
    items: { characters: ["crab"] },
    joke: {
      claims: "The towel claimed the whole spot.",
      shows: "A slice of toast under a towel.",
      target: ["situation"],
      benign: "Only a towel and toast are involved.",
      wordplay: {
        phrase: "It was toast",
        obvious: "it was finished",
        surprise: "a real slice of toast",
      },
    },
  },
  {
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
  },
  {
    caption: "The umbrella lost the breeze. It was toast.",
    scene: "A crab chases a tilted umbrella beside a slice of toast.",
    size: "1024x1536",
    why: "Toast means finished and also a real slice of toast.",
    items: { characters: ["crab"], props: ["beach-umbrella"] },
    joke: {
      claims: "The umbrella could not handle the wind.",
      shows: "A slice of toast watching a tilted umbrella.",
      target: ["both"],
      benign: "Windy beach days happen to everyone.",
      wordplay: {
        phrase: "It was toast",
        obvious: "the umbrella was finished",
        surprise: "a real slice of toast",
      },
    },
    new: true,
  },
] as const;

function fieldIn(value: unknown, key: string): unknown {
  return Reflect.get(Object(value), key);
}

function listIn(value: unknown, key: string): readonly unknown[] {
  const found = fieldIn(value, key);
  if (!Array.isArray(found)) throw new Error(`Expected array at ${key}.`);
  return found;
}

function stringListIn(value: unknown, key: string): readonly string[] {
  return listIn(value, key).map(String);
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

function runChoiceJourney(entry: string, prefix: string, withWaiting: boolean) {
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
  expect(brief.message).toContain("meme make plan");

  const file2Bytes = new TextEncoder().encode(
    `${JSON.stringify(choiceConcepts[1], null, 2)}\n`,
  );
  writeFileSync(join(home, "c1.json"), JSON.stringify(choiceConcepts[0]));
  writeFileSync(join(home, "c2.json"), file2Bytes);
  writeFileSync(join(home, "c3.json"), JSON.stringify(choiceConcepts[2]));

  const planned = invokeJson(
    entry,
    home,
    "meme",
    "make",
    "plan",
    "--concept",
    "c1.json",
    "--concept",
    "c2.json",
    "--concept",
    "c3.json",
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
  const choices = listIn(planned.data, "choices");
  expect(choices).toHaveLength(3);

  const choice2 = choices[1];
  const run2 = textIn(choice2, "run");
  const handInPath2 = textIn(choice2, "path");
  const prompt2 = textIn(choice2, "finishedPrompt");
  const yes2 = stringListIn(choice2, "yesCommand");

  if (withWaiting) {
    const waiting = invokeJson(entry, home, ...yes2);
    expect(waiting.exitCode, waiting.message).toBe(3);
    expect(waiting.causeCode).toBe("DOMAIN_IMAGE_WAITING");
  } else {
    mkdirSync(join(home, "state", "agent-content-studio", "hand-in"), {
      recursive: true,
    });
  }

  writeFileSync(
    handInPath2,
    createPictureBytes({
      width: 10,
      height: 10,
      colorType: 2,
      bitDepth: 8,
      interlace: 0,
      seed: 7,
    }),
  );

  const made = invokeJson(entry, home, ...yes2);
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

  const looked = invokeJson(entry, home, "meme", "look", run2);
  expect(looked.causeCode).toBe("SUCCESS_UNCHANGED");
  expect(fieldIn(looked.data, "state")).toBe("done");

  const promote = invokeJson(
    entry,
    home,
    "artifact",
    "promote",
    "plan",
    `art-${run2}`,
  );
  expect(promote.causeCode).toBe("SUCCESS_UNCHANGED");
  expect(textIn(fieldIn(promote.data, "provenance"), "finishedPrompt")).toBe(
    prompt2,
  );

  const stateBase = join(home, "state", "agent-content-studio");
  expect(readdirSync(join(stateBase, "catalogue", "runs"))).toEqual([
    `${run2}.json`,
  ]);
  expect(readdirSync(join(stateBase, "hand-in"))).toEqual([`${run2}.png`]);
  const savedConceptBytes = new Uint8Array(
    readFileSync(join(stateBase, "catalogue", "concepts", `art-${run2}.json`)),
  );
  expect(savedConceptBytes).toEqual(file2Bytes);
}

describe("choice subprocess journey through src/cli.ts and dist/agent-content-studio.mjs", () => {
  test("source CLI completes brief, 3-choice plan, pick 2, waiting, make, look and promote plan", () => {
    runChoiceJourney(sourceCli, "choice-src-", true);
  });

  test("built bundle completes brief, 3-choice plan, pick 2, waiting, make, look and promote plan", () => {
    runChoiceJourney(bundleCli, "choice-dist-", true);
  });

  test("source CLI and built bundle complete brief, 3-choice plan, pick 2, make, look and promote plan when PNG is ready", () => {
    runChoiceJourney(sourceCli, "choice-imm-src-", false);
    runChoiceJourney(bundleCli, "choice-imm-dist-", false);
  });
});
