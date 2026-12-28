import { existsSync, lstatSync, readlinkSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { decodeStrict } from "../src/shared/strict-text.ts";
import { refusalDocsUrl, runEntry } from "./refusal-entry.ts";

const usage =
  "Usage: bun scripts/build-picture-program.ts <entry> <outfile>. Pass an entry path and an output path outside dist/.\n";
const maxLinkHops = 40;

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

function isSymlink(targetPath: string): boolean {
  try {
    return lstatSync(targetPath).isSymbolicLink();
  } catch (error) {
    const code: unknown = Reflect.get(Object(error), "code");
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    throw error;
  }
}

function realPathThroughLinks(targetPath: string): string {
  let current = resolve(targetPath);
  for (let hop = 0; hop < maxLinkHops; hop += 1) {
    if (existsSync(current)) return realpathSync(current);
    if (isSymlink(current)) {
      current = resolve(dirname(current), readlinkSync(current));
      continue;
    }
    const segments: string[] = [];
    let walk = current;
    let followed = false;
    while (!existsSync(walk)) {
      if (isSymlink(walk)) {
        const target = resolve(dirname(walk), readlinkSync(walk));
        current = join(target, ...segments);
        followed = true;
        break;
      }
      const parent = dirname(walk);
      if (parent === walk) return current;
      segments.unshift(basename(walk));
      walk = parent;
    }
    if (!followed) return join(realpathSync(walk), ...segments);
  }
  return current;
}

function isInsideDist(root: string, outputPath: string): boolean {
  const distFolder = realPathThroughLinks(resolve(root, "dist"));
  const resolvedOutput = realPathThroughLinks(resolve(root, outputPath));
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
      cause: `Refused to write a compiled picture program into dist/: ${input.outputPath}. Choose an output path outside dist/, then run the build again.`,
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
      cause: `bun build --compile failed (${String(result.exitCode)}): ${detail}. Check the entry path and Bun version, then run the build again.`,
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
