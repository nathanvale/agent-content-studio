import {
  runPictureProgramEntry,
  runPictureProgram,
} from "./picture-program.ts";

export async function runProgramEntry(
  folder: string,
  env: Readonly<Record<string, string | undefined>>,
  signal: AbortSignal,
): Promise<number> {
  return await runPictureProgram({
    folder,
    env,
    signal,
    call: fetch,
  });
}

if (import.meta.main) await runPictureProgramEntry(fetch);
