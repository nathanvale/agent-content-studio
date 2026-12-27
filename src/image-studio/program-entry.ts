import { refusalDocsUrl, runEntry } from "../../scripts/refusal-entry.ts";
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

if (import.meta.main)
  await runEntry(
    {
      check: "picture-program",
      repair:
        "open the Run's folder; if it holds a file named sent, the picture may already be paid for, so do not ask for it again.",
      docs: refusalDocsUrl({ page: "picture-program" }),
    },
    () => runPictureProgramEntry(fetch),
  );
