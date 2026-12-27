import { refusalDocsUrl, runEntry } from "../../scripts/refusal-entry.ts";
import { runPictureProgramEntry } from "./picture-program.ts";

export function runProgramEntry(
  folder?: string,
  env?: Readonly<Record<string, string | undefined>>,
): Promise<number> {
  return runPictureProgramEntry(fetch, folder, env);
}

if (import.meta.main)
  await runEntry(
    {
      check: "picture-program",
      repair:
        "open the Run's folder; if it holds a file named sent, the picture may already be paid for, so do not ask for it again.",
      docs: refusalDocsUrl({ page: "picture-program" }),
    },
    runProgramEntry,
  );
