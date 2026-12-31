import { expect } from "bun:test";
import { renameSync, rmSync } from "node:fs";
import { join } from "node:path";

import { sha256Of } from "../../src/keep/rules.ts";
import { packSha256Of } from "../../src/pack/rules.ts";
import {
  fieldIn,
  listIn,
  planMeme,
  promoteMeme,
  setTestSpendingCap,
} from "./meme.ts";

import {
  memePack,
  pickRaincoat,
  privateFolderWith,
  privateLooks,
  privatePicture,
  raincoatConcept,
  writePrivateFile,
} from "./private-packs.ts";
import { skeleton } from "./skeleton.ts";

export const packLock = "locked/packs.raincoat-cast@1.json";
export const archetypeLock = "locked/archetypes.raincoat-ink@1.json";
export const editedPack = memePack("raincoat-cast", {
  characters: {
    raincoat: {
      looksLike: privateLooks,
      meaning: "My edit",
      image: { file: "raincoat.png", sha256: sha256Of(privatePicture) },
    },
  },
});

export function recordOf(part: string, reference: string, raw: unknown) {
  return { lockFormat: 1, part, reference, sha256: packSha256Of(raw) };
}

export function savePack(folder: string, pack: unknown) {
  writePrivateFile(
    folder,
    "packs",
    "raincoat-cast@1.json",
    JSON.stringify(pack),
  );
}

export function saveLockRecord(folder: string, content: string) {
  const parked = writePrivateFile(folder, "packs", "parked", content);
  const target = join(folder, packLock);
  rmSync(target, { force: true });
  renameSync(parked, target);
}

export async function studioWithPreview(folder = privateFolderWith()) {
  const studio = skeleton({ privateFolder: folder });
  await setTestSpendingCap(studio.stateRoot);
  const preview = async () => {
    const { run, yes } = await planMeme(studio, raincoatConcept, pickRaincoat);
    const made = await studio.run(yes);
    expect(made.causeCode, made.message).toBe("SUCCESS_COMPLETED");
    return `art-${run}`;
  };
  return { folder, studio, preview, artifact: await preview() };
}

export async function lockedStudio() {
  const made = await studioWithPreview();
  const done = await promoteMeme(made.studio, made.artifact);
  expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
  return made;
}

export async function stageOf(
  studio: ReturnType<typeof skeleton>,
  artifact: string,
): Promise<unknown> {
  const report = await studio.run(["state", "report"]);
  const found = listIn(report.data, "artifacts").find(
    (each) => fieldIn(each, "artifact") === artifact,
  );
  return fieldIn(found, "stage");
}
