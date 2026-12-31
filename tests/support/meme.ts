import { expect } from "bun:test";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { Catalogue } from "../../src/catalogue/catalogue.ts";
import { HandedInImageStudio } from "../../src/handed-in/image-studio.ts";
import { readBytes } from "../../src/shared/read-bytes.ts";
import { changeSpendingCap } from "../../src/spending/change.ts";
import { parseCapCost } from "../../src/spending/cost.ts";
import { readSpendingCapState } from "../../src/spending/store.ts";
import { createPictureBytes } from "./picture-bytes.ts";
import { skeleton } from "./skeleton.ts";

type MemeStudio = ReturnType<typeof skeleton>;

export const aSha256: unknown = expect.stringMatching(/^[0-9a-f]{64}$/);
export const someText: unknown = expect.stringMatching(/\w/);

export function textWith(part: string): unknown {
  return expect.stringContaining(part);
}

export const madeUpConcept = {
  caption: "Low tide, high hopes",
  scene: "A made-up crab holds a tiny umbrella on a wide beach",
  size: "1024x1536",
} as const;

export function writeConcept(
  studio: MemeStudio,
  concept: unknown = madeUpConcept,
): string {
  const path = join(studio.home, "concept.json");
  writeFileSync(path, JSON.stringify(concept));
  return path;
}

export function textIn(value: unknown, ...path: readonly string[]): string {
  let found = value;
  for (const key of path) found = Reflect.get(Object(found), key);
  if (typeof found !== "string")
    throw new Error(`Expected text at ${path.join(".")}.`);
  return found;
}

export function yesCommandIn(data: unknown, label: string): readonly string[] {
  const yesCommand: unknown = Reflect.get(Object(data), "yesCommand");
  if (!Array.isArray(yesCommand))
    throw new Error(`The ${label} gave no yes command.`);
  return yesCommand.map(String);
}

export async function planMeme(
  studio: MemeStudio,
  concept?: unknown,
  extraFlags: readonly string[] = [],
) {
  const path = writeConcept(studio, concept);
  const plan = await studio.run([
    "meme",
    "make",
    "plan",
    "--concept",
    path,
    ...extraFlags,
  ]);
  expect(plan).toMatchObject({ causeCode: "SUCCESS_UNCHANGED" });
  return {
    plan,
    path,
    run: textIn(plan.data, "run"),
    fingerprint: textIn(plan.data, "fingerprint"),
    yes: yesCommandIn(plan.data, "Plan"),
  };
}

export async function setTestSpendingCap(
  catalogueOrStateRoot: Catalogue | string,
  usd = "100.00",
): Promise<void> {
  const catalogue =
    typeof catalogueOrStateRoot === "string"
      ? new Catalogue(join(catalogueOrStateRoot, "catalogue"))
      : catalogueOrStateRoot;
  const parsed = parseCapCost(usd);
  if (!parsed.ok) throw new Error(parsed.message);
  const clock = {
    now: () => 0,
    wait: () => Promise.resolve(),
    timeZone: "UTC",
  };
  const current = await readSpendingCapState({ catalogue, clock });
  const oldCap = current.ok ? current.value.cap : null;
  if (oldCap === parsed.value) return;
  const changed = await changeSpendingCap({
    catalogue,
    clock,
    signal: new AbortController().signal,
    newCap: parsed.value,
    oldCap,
  });
  if (!changed.ok) throw new Error(changed.message);
}

export async function makePicture(studio: MemeStudio): Promise<string> {
  await setTestSpendingCap(studio.stateRoot);
  const { run, yes } = await planMeme(studio);
  expect(await studio.run(yes)).toMatchObject({
    causeCode: "SUCCESS_COMPLETED",
  });
  return run;
}

export async function planPromoteMeme(studio: MemeStudio, artifact: string) {
  const plan = await studio.run(["artifact", "promote", "plan", artifact]);
  expect(plan).toMatchObject({ causeCode: "SUCCESS_UNCHANGED" });
  return {
    plan,
    fingerprint: textIn(plan.data, "fingerprint"),
    yes: yesCommandIn(plan.data, "promote Plan"),
  };
}

export const handInFlags = [
  "--made-with",
  "a drawing app",
  "--source-type",
  "digitalCreation",
] as const;

export function fieldIn(value: unknown, key: string): unknown {
  return Reflect.get(Object(value), key);
}

export function listIn(value: unknown, key: string): readonly unknown[] {
  const found = fieldIn(value, key);
  if (!Array.isArray(found)) throw new Error(`Expected array at ${key}.`);
  return found;
}

export function stringListIn(value: unknown, key: string): readonly string[] {
  return listIn(value, key).map(String);
}

export function makeHandInStudio() {
  return skeleton({
    imageStudioPort: (stateRoot) =>
      new HandedInImageStudio(join(stateRoot, "hand-in"), readBytes),
  });
}

export function samplePng(seed: number): Uint8Array {
  return createPictureBytes({
    width: 4,
    height: 4,
    colorType: 6,
    bitDepth: 8,
    interlace: 0,
    seed,
  });
}

export async function completeHandInRun(
  studio: MemeStudio,
  yes: readonly string[],
  handInPath: string,
  seed: number,
) {
  mkdirSync(join(studio.stateRoot, "hand-in"), { recursive: true });
  writeFileSync(handInPath, samplePng(seed));
  const done = await studio.run(yes);
  expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
  return done;
}

export async function promoteMeme(studio: MemeStudio, artifact: string) {
  const { yes } = await planPromoteMeme(studio, artifact);
  return studio.run(yes);
}

export async function makeFinalMeme(studio: MemeStudio, caption: string) {
  await setTestSpendingCap(studio.stateRoot);
  const { run, yes } = await planMeme(studio, { ...madeUpConcept, caption });
  const made = await studio.run(yes);
  expect(made.causeCode, made.message).toBe("SUCCESS_COMPLETED");
  const artifact = `art-${run}`;
  const promoted = await promoteMeme(studio, artifact);
  expect(promoted.causeCode, promoted.message).toBe("SUCCESS_COMPLETED");
  return { run, artifact };
}

export function collectAllFiles(root: string): readonly string[] {
  if (!existsSync(root)) return [];
  const found: string[] = [];
  for (const entry of readdirSync(root)) {
    const full = join(root, entry);
    const stat = lstatSync(full);
    if (stat.isDirectory()) found.push(...collectAllFiles(full));
    else if (stat.isFile()) found.push(full);
  }
  return found;
}
