import type { Stats } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

type Inspect = (path: string) => Promise<Stats>;

async function present(
  path: string,
  inspect: Inspect,
): Promise<Stats | undefined> {
  try {
    return await inspect(path);
  } catch (error) {
    if (Reflect.get(Object(error), "code") === "ENOENT") return undefined;
    throw error;
  }
}

export async function partialWrite(
  path: string,
  inspect: Inspect = lstat,
): Promise<string | undefined> {
  const record = await present(path, inspect);
  if (record === undefined) return undefined;
  const prefix = `.${basename(path)}.tmp-`;
  const folder = dirname(path);
  for (const name of await readdir(folder)) {
    if (!name.startsWith(prefix)) continue;
    const candidate = join(folder, name);
    const entry = await present(candidate, inspect);
    if (entry?.isFile() && entry.dev === record.dev && entry.ino === record.ino)
      return candidate;
  }
  return undefined;
}
