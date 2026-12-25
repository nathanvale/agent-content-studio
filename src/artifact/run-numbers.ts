import type { Parsed } from "../pack/rules.ts";
import { RunKey } from "./rules.ts";

const tryKeyPattern = /^(.+)-try-([2-9]|[1-9][0-9]{1,3})$/;
const maxTryNumber = 9999;

type MemeRun = {
  readonly meme: RunKey;
  readonly number: number;
};

export type FoundMemeRun = {
  readonly number: number;
  readonly run: RunKey;
  readonly hasSavedPicture: boolean;
};

export function parseMemeRun(run: RunKey): MemeRun {
  const match = tryKeyPattern.exec(run.text);
  if (match === null) return { meme: run, number: 1 };
  const prefix = match[1];
  const digits = match[2];
  if (prefix === undefined || digits === undefined)
    return { meme: run, number: 1 };
  const meme = RunKey.parse(prefix);
  return meme.ok
    ? { meme: meme.value, number: Number(digits) }
    : { meme: run, number: 1 };
}

export function memeRunKeyFor(meme: RunKey, number: number): Parsed<RunKey> {
  if (!Number.isInteger(number) || number < 1 || number > maxTryNumber)
    return {
      ok: false,
      cause: `Try number ${String(number)} for ${meme.text} is outside 1 to ${String(maxTryNumber)}`,
      repair: "Start a new meme with meme make plan instead of --try-again.",
    };
  if (number === 1) return { ok: true, value: meme };
  const raw = `${meme.text}-try-${String(number)}`;
  const parsed = RunKey.parse(raw);
  return parsed.ok
    ? { ok: true, value: parsed.value }
    : {
        ok: false,
        cause: `The Run key ${JSON.stringify(raw)} for try ${String(number)} of ${meme.text} is over the 64-character Run key limit`,
        repair: "Start a new meme with meme make plan instead of --try-again.",
      };
}

function runKeyFromRunFile(name: string): RunKey | null {
  if (name.startsWith(".") || !name.endsWith(".json")) return null;
  const parsed = RunKey.parse(name.slice(0, -".json".length));
  return parsed.ok ? parsed.value : null;
}

function runKeyFromArtifactFile(name: string): RunKey | null {
  if (name.startsWith(".") || !name.startsWith("art-")) return null;
  const dot = name.indexOf(".");
  if (dot <= 4) return null;
  const parsed = RunKey.parse(name.slice(4, dot));
  return parsed.ok ? parsed.value : null;
}

function isSavedPictureFile(name: string, key: RunKey): boolean {
  return (
    name === `art-${key.text}.preview.png` ||
    name === `art-${key.text}.final.png`
  );
}

export function memeRunsFromNames(
  meme: RunKey,
  runNames: readonly string[],
  artifactNames: readonly string[],
): readonly FoundMemeRun[] {
  const byNumber = new Map<
    number,
    { readonly run: RunKey; hasSavedPicture: boolean }
  >();
  const record = (key: RunKey | null, savedPicture: boolean) => {
    if (key === null) return;
    const parsed = parseMemeRun(key);
    if (parsed.meme.text !== meme.text) return;
    const existing = byNumber.get(parsed.number);
    if (existing === undefined) {
      byNumber.set(parsed.number, {
        run: key,
        hasSavedPicture: savedPicture,
      });
    } else if (savedPicture) {
      existing.hasSavedPicture = true;
    }
  };
  for (const name of runNames) record(runKeyFromRunFile(name), false);
  for (const name of artifactNames) {
    const key = runKeyFromArtifactFile(name);
    record(key, key !== null && isSavedPictureFile(name, key));
  }
  return [...byNumber.entries()]
    .toSorted(([left], [right]) => left - right)
    .map(([number, entry]) => ({
      number,
      run: entry.run,
      hasSavedPicture: entry.hasSavedPicture,
    }));
}

export function hasRunNumber(input: {
  readonly run: RunKey;
  readonly runNames: readonly string[];
  readonly artifactNames: readonly string[];
}): boolean {
  const { meme, number } = parseMemeRun(input.run);
  return memeRunsFromNames(meme, input.runNames, input.artifactNames).some(
    (entry) => entry.number === number,
  );
}

export function nextRunNumber(input: {
  readonly meme: RunKey;
  readonly runNames: readonly string[];
  readonly artifactNames: readonly string[];
  readonly floor: number;
}): number {
  let highest = input.floor;
  for (const entry of memeRunsFromNames(
    input.meme,
    input.runNames,
    input.artifactNames,
  )) {
    if (entry.number > highest) highest = entry.number;
  }
  return highest + 1;
}
