import { dirname, resolve, sep } from "node:path";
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
      cwd: dirname(resolvedOutput),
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
  args: readonly string[] = process.argv.slice(2),
  root: string = process.cwd(),
  say: Pick<NodeJS.WriteStream, "write"> = process.stderr,
): number {
  const [entryPath, outputPath] = args;
  if (
    args.length !== 2 ||
    entryPath === undefined ||
    outputPath === undefined
  ) {
    say.write(usage);
    return 2;
  }
  const built = buildPictureProgram({ root, entryPath, outputPath });
  if (built.ok) return 0;
  say.write(`${built.cause}\n`);
  return 1;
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
    runPictureProgramBuild,
  );
