import { lstatSync, unlinkSync } from "node:fs";

export function codeOf(error: unknown): string | undefined {
  const code: unknown = Reflect.get(Object(error), "code");
  return typeof code === "string" ? code : undefined;
}

export type PathRemoveAnswer =
  | { readonly ok: true; readonly changed: boolean }
  | {
      readonly ok: false;
      readonly path: string;
      readonly cause: string;
      readonly repair: string;
    };

export function removePlainPath(path: string): PathRemoveAnswer {
  try {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink() || !stat.isFile())
      return {
        ok: false,
        path,
        cause: `${path} is a symbolic link or not a plain file, so it was not followed`,
        repair: `Inspect ${path} by hand, then run the same meme remove command again.`,
      };
    unlinkSync(path);
    return { ok: true, changed: true };
  } catch (error) {
    const code = codeOf(error);
    if (code === "ENOENT") return { ok: true, changed: false };
    return {
      ok: false,
      path,
      cause: `Could not remove ${path} (${code ?? "error"})`,
      repair: `Check permissions on ${path}, then run the same meme remove command again.`,
    };
  }
}
