import { expect } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { skeleton } from "./skeleton.ts";

type ConceptStudio = ReturnType<typeof skeleton>;

export const aSha256: unknown = expect.stringMatching(/^[0-9a-f]{64}$/);
export const someText: unknown = expect.stringMatching(/\w/);

export function textWith(part: string): unknown {
  return expect.stringContaining(part);
}

export const madeUpConcept = {
  caption: "Low tide, high hopes",
  picture: "A made-up crab holds a tiny umbrella on a wide beach",
  size: "1024x1536",
} as const;

export function writeConcept(
  studio: ConceptStudio,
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

export async function planConcept(studio: ConceptStudio, concept?: unknown) {
  const path = writeConcept(studio, concept);
  const plan = await studio.run(["meme", "make", "plan", "--concept", path]);
  expect(plan).toMatchObject({ causeCode: "SUCCESS_UNCHANGED" });
  const yes: unknown = Reflect.get(Object(plan.data), "yes");
  if (!Array.isArray(yes)) throw new Error("The Plan gave no yes command.");
  return {
    plan,
    path,
    run: textIn(plan.data, "run"),
    fingerprint: textIn(plan.data, "fingerprint"),
    yes: yes.map(String),
  };
}

export async function makePicture(studio: ConceptStudio): Promise<string> {
  const { run, yes } = await planConcept(studio);
  expect(await studio.run(yes)).toMatchObject({
    causeCode: "SUCCESS_COMPLETED",
  });
  return run;
}
