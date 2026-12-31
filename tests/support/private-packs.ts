import { expect } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { unchangedEffects } from "agent-cli-kernel";
import { sha256Of } from "../../src/keep/rules.ts";
import { fieldIn, listIn, writeConcept } from "./meme.ts";
import { createPictureBytes } from "./picture-bytes.ts";
import { skeleton } from "./skeleton.ts";
import { testFolder } from "./test-folder.ts";

export const hiddenDetail = "made-up-camera-detail";
export const privateMeaning = "made-up-meaning-never-sent";
export const privateLooks = "tall figure in a yellow raincoat";

export const privatePicture = createPictureBytes({
  width: 8,
  height: 8,
  colorType: 2,
  bitDepth: 8,
  interlace: 0,
  seed: 71,
  extraChunks: [
    {
      type: "tEXt",
      data: new TextEncoder().encode(`Comment\0${hiddenDetail}`),
    },
  ],
});

export function memePack(name: string, settings: unknown, version = 1) {
  return {
    $schema: "urn:agent-content-studio:pack-format:1",
    packFormat: 1,
    name,
    version,
    settings,
  };
}

export const raincoatPack = memePack("raincoat-cast", {
  characters: {
    raincoat: {
      looksLike: privateLooks,
      meaning: privateMeaning,
      image: { file: "raincoat.png", sha256: sha256Of(privatePicture) },
    },
  },
});

export const raincoatArchetype = {
  name: "raincoat-ink",
  version: 1,
  about: "Ink lines with the made-up raincoat cast.",
  packs: ["ink-style@1", "raincoat-cast@1"],
};

export const raincoatConcept = {
  caption: "Rain or shine",
  scene: "A figure waits for a bus in the sun.",
  size: "1024x1024",
  items: { characters: ["raincoat"] },
};

export function writePrivateFile(
  folder: string,
  part: "packs" | "archetypes",
  name: string,
  content: string | Uint8Array,
): string {
  mkdirSync(join(folder, part), { recursive: true });
  const path = join(folder, part, name);
  writeFileSync(path, content);
  return path;
}

export function privateFolderWith(
  packs: Readonly<Record<string, unknown>> = {
    "raincoat-cast@1.json": raincoatPack,
  },
  archetypes: Readonly<Record<string, unknown>> = {
    "raincoat-ink@1.json": raincoatArchetype,
  },
): string {
  const folder = testFolder("private-packs-");
  for (const [name, pack] of Object.entries(packs))
    writePrivateFile(folder, "packs", name, JSON.stringify(pack));
  for (const [name, archetype] of Object.entries(archetypes))
    writePrivateFile(folder, "archetypes", name, JSON.stringify(archetype));
  writePrivateFile(folder, "packs", "raincoat.png", privatePicture);
  return folder;
}

export const secretWord = "made-up-secret-word";
export const pickRaincoat = ["--archetype", "raincoat-ink"];

export function namesIn(value: unknown, key: string, field = "name") {
  return listIn(value, key).map((entry) => fieldIn(entry, field));
}

export async function listFor(privateFolder: string | null) {
  const studio = skeleton({ privateFolder });
  const listed = await studio.run(["archetype", "list"]);
  expect(listed.causeCode).toBe("SUCCESS_UNCHANGED");
  return listed;
}

export async function refusedPlan(
  privateFolder: string,
  archetype = "raincoat-ink",
  concept: unknown = raincoatConcept,
) {
  const studio = skeleton({ privateFolder });
  const refused = await studio.run([
    "meme",
    "make",
    "plan",
    "--concept",
    writeConcept(studio, concept),
    "--archetype",
    archetype,
  ]);
  expect(refused.effects).toEqual(unchangedEffects);
  return refused;
}
