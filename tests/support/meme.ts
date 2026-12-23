import { expect } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { skeleton } from "./skeleton.ts";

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

function yesCommandIn(data: unknown, label: string): readonly string[] {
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

export async function makePicture(studio: MemeStudio): Promise<string> {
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

export async function promoteMeme(studio: MemeStudio, artifact: string) {
  const { yes } = await planPromoteMeme(studio, artifact);
  return studio.run(yes);
}
