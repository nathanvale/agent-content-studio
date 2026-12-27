import { resolve, sep } from "node:path";
import { decodeStrict } from "../src/shared/strict-text.ts";
import { refusalDocsUrl, runEntry } from "./refusal-entry.ts";

const usage = "Usage: bun scripts/build-picture-program.ts <entry> <outfile>\n";

export const pictureProgramBuildFlags = [
  "--compile",
  "--no-compile-autoload-bunfig",
  "--no-compile-autoload-dotenv",
  "--no-compile-autoload-tsconfig",
  "--no-compile-autoload-package-json",
] as const;

export type PictureProgramBuildResult =
  | { readonly ok: true; readonly outputPath: string }
  | { readonly ok: false; readonly cause: string };

function isInsideDist(root: string, outputPath: string): boolean {
  const distFolder = resolve(root, "dist");
  const resolvedOutput = resolve(root, outputPath);
  return (
    resolvedOutput === distFolder ||
    resolvedOutput.startsWith(`${distFolder}${sep}`)
  );
}

export function buildPictureProgram(input: {
  readonly root: string;
  readonly entryPath: string;
  readonly outputPath: string;
  readonly extraFlags?: readonly string[];
}): PictureProgramBuildResult {
  if (isInsideDist(input.root, input.outputPath))
    return {
      ok: false,
      cause: `Refused to write a compiled picture program into dist/: ${input.outputPath}.`,
    };
  const resolvedEntry = resolve(input.root, input.entryPath);
  const resolvedOutput = resolve(input.root, input.outputPath);
  const flags = input.extraFlags ?? pictureProgramBuildFlags;
  const result = Bun.spawnSync(
    [
      process.execPath,
      "build",
      ...flags,
      resolvedEntry,
      "--outfile",
      resolvedOutput,
    ],
    {
      cwd: input.root,
      env: { ...process.env },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  if (result.exitCode !== 0) {
    const decoded = decodeStrict(new Uint8Array(result.stderr));
    const detail =
      decoded.kind === "ok" ? decoded.text.trim() : "unreadable stderr";
    return {
      ok: false,
      cause: `bun build --compile failed (${String(result.exitCode)}): ${detail}`,
    };
  }
  return { ok: true, outputPath: resolvedOutput };
}

export function runPictureProgramBuild(
  args: readonly string[],
  root: string = process.cwd(),
): { readonly code: number; readonly stderr: string } {
  const [entryPath, outputPath] = args;
  if (args.length !== 2 || entryPath === undefined || outputPath === undefined)
    return { code: 2, stderr: usage };
  const built = buildPictureProgram({ root, entryPath, outputPath });
  return built.ok
    ? { code: 0, stderr: "" }
    : { code: 1, stderr: `${built.cause}\n` };
}

if (import.meta.main)
  await runEntry(
    {
      check: "build:picture-program",
      repair:
        "pass an entry path and an output path outside dist/, then run bun run build:picture-program again.",
      docs: refusalDocsUrl({ page: "build-picture-program" }),
      exitCode: 2,
    },
    () => {
      const { code, stderr } = runPictureProgramBuild(process.argv.slice(2));
      if (stderr !== "") process.stderr.write(stderr);
      return code;
    },
  );
