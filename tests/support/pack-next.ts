import { linkSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { stringListIn } from "./meme.ts";
import { writePrivateFile } from "./private-packs.ts";
import { skeleton } from "./skeleton.ts";

export function privateFiles(folder: string): Readonly<Record<string, string>> {
  return Object.fromEntries(
    readdirSync(folder, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name))
      .toSorted()
      .map((path) => [
        path.slice(folder.length + 1),
        readFileSync(path).toString("latin1"),
      ]),
  );
}

export function jsonIn(folder: string, path: string): unknown {
  const value: unknown = JSON.parse(readFileSync(join(folder, path), "utf8"));
  return value;
}

export function leaveCutShort(
  folder: string,
  part: "packs" | "archetypes",
  name: string,
  content: string,
): void {
  const path = writePrivateFile(folder, part, name, content);
  linkSync(path, join(folder, part, `.${name}.tmp-1-made-up`));
}

export async function planNext(
  privateFolder: string,
  pack = "raincoat-cast@1",
  studio = skeleton({ privateFolder }),
) {
  const planned = await studio.run(["pack", "next", "plan", pack]);
  return {
    studio,
    planned,
    sayYes: () => studio.run(stringListIn(planned.data, "yesCommand")),
  };
}
