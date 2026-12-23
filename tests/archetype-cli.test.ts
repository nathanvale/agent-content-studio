import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createPictureBytes } from "./support/picture-bytes.ts";
import { textIn } from "./support/meme.ts";
import { testFolder } from "./support/test-folder.ts";

const sourceCli = resolve(import.meta.dir, "../src/cli.ts");
const bundleCli = resolve(import.meta.dir, "../dist/agent-content-studio.mjs");

const concept = {
  caption: "Low tide, high hopes",
  scene: "A crab holds an umbrella on a wide beach.",
  size: "1024x1536",
  items: { characters: ["crab"], props: ["beach-umbrella"] },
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

function runJourney(entry: string, prefix: string) {
  const home = testFolder(prefix);
  const conceptPath = join(home, "concept.json");
  writeFileSync(conceptPath, JSON.stringify(concept));

  const listed = invokeJson(entry, home, "archetype", "list");
  expect({ exitCode: listed.exitCode, stderr: listed.stderr }).toEqual({
    exitCode: 0,
    stderr: "",
  });
  expect(listed.causeCode).toBe("SUCCESS_UNCHANGED");

  const planned = invokeJson(
    entry,
    home,
    "meme",
    "make",
    "plan",
    "--concept",
    "concept.json",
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

  const run = textIn(planned.data, "run");
  const handInPath = textIn(planned.data, "path");
  const yesCommand = stringListIn(planned.data, "yesCommand");

  const waiting = invokeJson(entry, home, ...yesCommand);
  expect(waiting.exitCode, waiting.message).toBe(3);
  expect(waiting.causeCode).toBe("DOMAIN_IMAGE_WAITING");

  const png = createPictureBytes({
    width: 12,
    height: 12,
    colorType: 2,
    bitDepth: 8,
    interlace: 0,
    seed: 19,
  });
  writeFileSync(handInPath, png);

  const made = invokeJson(entry, home, ...yesCommand);
  expect(
    { exitCode: made.exitCode, causeCode: made.causeCode, stderr: made.stderr },
    made.message,
  ).toEqual({
    exitCode: 0,
    causeCode: "SUCCESS_COMPLETED",
    stderr: "",
  });

  const looked = invokeJson(entry, home, "meme", "look", run);
  expect(looked.causeCode).toBe("SUCCESS_UNCHANGED");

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
    listed: listed.data,
    normalizedPlan: {
      caption: fieldIn(planned.data, "caption"),
      scene: fieldIn(planned.data, "scene"),
      finishedPrompt: fieldIn(planned.data, "finishedPrompt"),
      size: fieldIn(planned.data, "size"),
      quality: fieldIn(planned.data, "quality"),
      why: fieldIn(planned.data, "why"),
      archetypes: fieldIn(planned.data, "archetypes"),
      packs: fieldIn(planned.data, "packs"),
      style: fieldIn(planned.data, "style"),
      items: fieldIn(planned.data, "items"),
      references: fieldIn(planned.data, "references"),
      madeWith: fieldIn(planned.data, "madeWith"),
      digitalSourceType: fieldIn(planned.data, "digitalSourceType"),
      cost: fieldIn(planned.data, "cost"),
    },
  };
}

test("source CLI and built bundle run the full archetype journey and produce identical Plans apart from Run key and path", () => {
  const fromSource = runJourney(sourceCli, "journey-src-");
  const fromBundle = runJourney(bundleCli, "journey-dist-");
  expect(fromBundle.listed).toEqual(fromSource.listed);
  expect(fromBundle.normalizedPlan).toEqual(fromSource.normalizedPlan);
});

test("source CLI and built bundle produce identical Plans and complete make, look and promote plan when the PNG is already saved", () => {
  const runImmediate = (entry: string, prefix: string) => {
    const home = testFolder(prefix);
    writeFileSync(join(home, "concept.json"), JSON.stringify(concept));
    const listed = invokeJson(entry, home, "archetype", "list");
    expect(listed.causeCode).toBe("SUCCESS_UNCHANGED");
    const planned = invokeJson(
      entry,
      home,
      "meme",
      "make",
      "plan",
      "--concept",
      "concept.json",
      "--archetype",
      "beach-ink",
      "--made-with",
      "a drawing app",
      "--source-type",
      "digitalCreation",
    );
    expect(planned.causeCode).toBe("SUCCESS_UNCHANGED");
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
        seed: 19,
      }),
    );
    const made = invokeJson(entry, home, ...yesCommand);
    expect(made.causeCode, made.message).toBe("SUCCESS_COMPLETED");
    const looked = invokeJson(entry, home, "meme", "look", run);
    expect(looked.causeCode).toBe("SUCCESS_UNCHANGED");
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
      listed: listed.data,
      finishedPrompt: textIn(planned.data, "finishedPrompt"),
      references: fieldIn(planned.data, "references"),
    };
  };
  const fromSource = runImmediate(sourceCli, "journey-imm-src-");
  const fromBundle = runImmediate(bundleCli, "journey-imm-dist-");
  expect(fromBundle).toEqual(fromSource);
});
