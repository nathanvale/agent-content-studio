import { describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import ts from "typescript";
import {
  buildPictureProgram,
  runPictureProgramBuild,
} from "../scripts/build-picture-program.ts";
import { runProgramEntry } from "../src/image-studio/program-entry.ts";
import { minimalSystemPath } from "./support/picture-program-plan.ts";
import { pictureProgramTestEntryPath } from "./support/picture-program-test-entry.ts";
import { testFolder } from "./support/test-folder.ts";

setDefaultTimeout(60_000);

const repoRoot = resolve(import.meta.dir, "..");
const testEntryPath = pictureProgramTestEntryPath;
const releaseEntryPath = resolve(repoRoot, "src/image-studio/program-entry.ts");

function listTsFiles(folder: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(folder)) {
    const full = join(folder, name);
    if (statSync(full).isDirectory()) out.push(...listTsFiles(full));
    else if (full.endsWith(".ts")) out.push(full);
  }
  return out;
}

describe("compiled picture program, CLI isolation and fixed address", () => {
  test("build script refuses dist/, compiles test entry without autoloading .env or bunfig.toml, and control shows both work with autoload on", () => {
    const root = testFolder("pic-compile-");
    const workDir = join(root, "work");
    const planDir = join(root, "plan");
    mkdirSync(workDir, { mode: 0o700, recursive: true });
    mkdirSync(planDir, { mode: 0o700, recursive: true });

    try {
      const said: string[] = [];
      const say = { write: (text: string) => said.push(text) > 0 };
      expect(runPictureProgramBuild([], repoRoot, say)).toBe(2);
      expect(said.pop()).toStartWith("Usage: ");
      expect(
        runPictureProgramBuild(
          [testEntryPath, "dist/picture-program"],
          repoRoot,
          say,
        ),
      ).toBe(1);
      const distRefusal = said.pop() ?? "";
      expect(distRefusal).toContain("dist/");
      expect(distRefusal).toContain("outside dist/");

      const linkToDist = join(root, "link-to-dist");
      symlinkSync(join(repoRoot, "dist"), linkToDist);
      const linkBuilt = buildPictureProgram({
        root: repoRoot,
        entryPath: testEntryPath,
        outputPath: join(linkToDist, "picture-program"),
      });
      expect(linkBuilt.ok).toBe(false);
      if (!linkBuilt.ok) {
        expect(linkBuilt.cause).toContain("dist/");
        expect(linkBuilt.cause).toContain("outside dist/");
      }

      const probeEntry = join(root, "probe.ts");
      writeFileSync(
        probeEntry,
        `import { writeFileSync } from "node:fs";
writeFileSync("observed.json", JSON.stringify({ envPlanted: process.env.PLANTED_VAR ?? null }));
`,
      );
      writeFileSync(join(workDir, ".env"), "PLANTED_VAR=from-dotenv\n");
      writeFileSync(
        join(workDir, "planted-preload.ts"),
        `import { writeFileSync } from "node:fs";
writeFileSync("preload-ran.txt", "yes");
`,
      );
      writeFileSync(
        join(workDir, "bunfig.toml"),
        'preload = ["./planted-preload.ts"]\n',
      );

      const controlBin = join(root, "probe-control");
      const controlBuilt = buildPictureProgram({
        root: repoRoot,
        entryPath: probeEntry,
        outputPath: controlBin,
        extraFlags: ["--compile"],
      });
      expect(controlBuilt.ok).toBe(true);
      const controlRun = Bun.spawnSync([controlBin], {
        cwd: workDir,
        env: { HOME: workDir, LANG: "C", PATH: minimalSystemPath },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(controlRun.exitCode, controlRun.stderr.toString()).toBe(0);
      expect(
        JSON.parse(readFileSync(join(workDir, "observed.json"), "utf8")),
      ).toEqual({ envPlanted: "from-dotenv" });
      expect(existsSync(join(workDir, "preload-ran.txt"))).toBe(true);

      rmSync(join(workDir, "observed.json"));
      rmSync(join(workDir, "preload-ran.txt"));

      const safeBin = join(root, "probe-safe");
      expect(runPictureProgramBuild([probeEntry, safeBin], repoRoot, say)).toBe(
        0,
      );
      expect(said).toEqual([]);
      const safeRun = Bun.spawnSync([safeBin], {
        cwd: workDir,
        env: { HOME: workDir, LANG: "C", PATH: minimalSystemPath },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(safeRun.exitCode, safeRun.stderr.toString()).toBe(0);
      expect(
        JSON.parse(readFileSync(join(workDir, "observed.json"), "utf8")),
      ).toEqual({ envPlanted: null });
      expect(existsSync(join(workDir, "preload-ran.txt"))).toBe(false);

      const compiledTestBin = join(root, "test-entry-bin");
      const compiledTestBuilt = buildPictureProgram({
        root: repoRoot,
        entryPath: testEntryPath,
        outputPath: compiledTestBin,
      });
      expect(compiledTestBuilt.ok).toBe(true);
      const compiledTestRun = Bun.spawnSync([compiledTestBin, planDir], {
        cwd: workDir,
        env: { HOME: workDir, LANG: "C", PATH: minimalSystemPath },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(compiledTestRun.exitCode, compiledTestRun.stderr.toString()).toBe(
        3,
      );
      expect(existsSync(join(workDir, "preload-ran.txt"))).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("compiled release entry exits 3 and writes nothing in an empty folder, and in-process runProgramEntry exits 3", async () => {
    const root = testFolder("pic-release-");
    const emptyFolder = join(root, "empty");
    mkdirSync(emptyFolder, { mode: 0o700, recursive: true });
    try {
      const inProcCode = await runProgramEntry(emptyFolder, {});
      expect(inProcCode).toBe(3);

      const releaseBin = join(root, "picture-program-release");
      const built = buildPictureProgram({
        root: repoRoot,
        entryPath: releaseEntryPath,
        outputPath: releaseBin,
      });
      expect(built.ok).toBe(true);
      const ran = Bun.spawnSync([releaseBin], {
        cwd: emptyFolder,
        env: { HOME: emptyFolder, LANG: "C", PATH: minimalSystemPath },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(ran.exitCode, ran.stderr.toString()).toBe(3);
      expect(ran.stdout.toString()).toBe("");
      expect(ran.stderr.toString()).toBe("");
      expect(readdirSync(emptyFolder)).toEqual(["program.lock"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("released CLI and its transitive imports never reference PictureProgramStudio or api.openai.com, and wire HandedInImageStudio", () => {
    const cliText = readFileSync(join(repoRoot, "src/cli.ts"), "utf8");
    expect(cliText).toContain("HandedInImageStudio");
    expect(cliText).not.toContain("PictureProgramStudio");
    expect(cliText).not.toContain("api.openai.com");

    const visited = new Set<string>();
    const queue = [join(repoRoot, "src/cli.ts")];
    while (queue.length > 0) {
      const current = queue.pop();
      if (current === undefined || visited.has(current)) continue;
      visited.add(current);
      const text = readFileSync(current, "utf8");
      expect(text).not.toContain("PictureProgramStudio");
      expect(text).not.toContain("api.openai.com");
      const matches = text.matchAll(/from\s+["'](\.[^"']+)["']/g);
      for (const match of matches) {
        const rel = match[1];
        if (rel === undefined) continue;
        const target = resolve(current, "..", rel);
        if (existsSync(target) && !visited.has(target)) queue.push(target);
      }
    }

    const bundlePath = join(repoRoot, "dist/agent-content-studio.mjs");
    if (existsSync(bundlePath)) {
      const bundleText = readFileSync(bundlePath, "utf8");
      expect(bundleText).not.toContain("PictureProgramStudio");
      expect(bundleText).not.toContain("api.openai.com");
    }
  });

  test("only program-entry.ts names fetch and only rules.ts names api.openai.com across src/", () => {
    const srcFiles = listTsFiles(join(repoRoot, "src"));
    const fetchHolders: string[] = [];
    const addressHolders: string[] = [];
    const envInRules: string[] = [];
    for (const file of srcFiles) {
      const rel = file.slice(repoRoot.length + 1);
      const text = readFileSync(file, "utf8");
      const source = ts.createSourceFile(
        file,
        text,
        ts.ScriptTarget.Latest,
        true,
      );
      let hasFetch = false;
      let hasEnv = false;
      const walk = (node: ts.Node) => {
        if (ts.isIdentifier(node) && node.text === "fetch") hasFetch = true;
        if (
          ts.isPropertyAccessExpression(node) &&
          node.name.text === "env" &&
          ts.isIdentifier(node.expression) &&
          (node.expression.text === "process" || node.expression.text === "Bun")
        )
          hasEnv = true;
        ts.forEachChild(node, walk);
      };
      walk(source);
      if (hasFetch) fetchHolders.push(rel);
      if (text.includes("api.openai.com")) addressHolders.push(rel);
      if (rel === "src/image-studio/rules.ts" && hasEnv) envInRules.push(rel);
    }
    expect(fetchHolders).toEqual(["src/image-studio/program-entry.ts"]);
    expect(addressHolders).toEqual(["src/image-studio/rules.ts"]);
    expect(envInRules).toEqual([]);
  });
});
