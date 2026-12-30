import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, sep } from "node:path";
import {
  collectAllFiles,
  fieldIn,
  madeUpConcept,
  planMeme,
  samplePng,
  setTestSpendingCap,
  stringListIn,
  textIn,
} from "./support/meme.ts";
import { makePreview, skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

const commandEntries = ["src/cli.ts", "dist/agent-content-studio.mjs"] as const;
const childMilliseconds = 20_000;
const journeyMilliseconds = 120_000;

function runRealCli(
  entry: (typeof commandEntries)[number],
  argv: readonly string[],
  env: Readonly<Record<string, string>>,
  cwd: string,
) {
  const child = Bun.spawnSync(
    [
      process.execPath,
      "--no-env-file",
      "run",
      join(import.meta.dir, "..", entry),
      ...argv,
    ],
    {
      cwd,
      env: {
        ...process.env,
        NO_COLOR: "1",
        FORCE_COLOR: "0",
        NO_OSC_STATUS: "1",
        ...env,
      },
      stdout: "pipe",
      stderr: "pipe",
      timeout: childMilliseconds,
      killSignal: "SIGKILL",
    },
  );
  return {
    exitCode: child.exitCode,
    stdout: child.stdout.toString(),
    stderr: child.stderr.toString(),
  };
}

function envelopeFrom(stdout: string): {
  readonly message: string;
  readonly result: {
    readonly causeCode: string;
    readonly data: unknown;
  };
} {
  const parsed: unknown = JSON.parse(stdout);
  const result = fieldIn(parsed, "result");
  return {
    message: textIn(parsed, "message"),
    result: {
      causeCode: textIn(result, "causeCode"),
      data: fieldIn(result, "data"),
    },
  };
}

describe("private-folder real CLI end-to-end and isolation", () => {
  test.each(commandEntries)(
    "%s: Promise 1 & 7: real CLI child process plans, records, and counts a Reaction, and words never leave private folder",
    (entry) => {
      const base = testFolder("acs-private-p1-");
      try {
        const fakeHome = join(base, "home");
        const xdgState = join(base, "xdg-state");
        const xdgConfig = join(base, "xdg-config");
        const xdgCache = join(base, "xdg-cache");
        const xdgData = join(base, "xdg-data");
        const privateFolder = join(base, "my-private");
        const stateRoot = join(xdgState, "agent-content-studio");
        for (const dir of [
          fakeHome,
          xdgState,
          xdgConfig,
          xdgCache,
          xdgData,
          privateFolder,
          stateRoot,
        ]) {
          mkdirSync(dir, { recursive: true });
        }
        const env = {
          HOME: fakeHome,
          XDG_STATE_HOME: xdgState,
          XDG_CONFIG_HOME: xdgConfig,
          XDG_CACHE_HOME: xdgCache,
          XDG_DATA_HOME: xdgData,
        };
        writeFileSync(
          join(stateRoot, "settings.json"),
          `${JSON.stringify({ "private-folder": privateFolder }, null, 2)}\n`,
        );
        const conceptPath = join(base, "concept.json");
        writeFileSync(
          conceptPath,
          JSON.stringify({ ...madeUpConcept, caption: "Real CLI crab" }),
        );

        const makePlan = runRealCli(
          entry,
          [
            "meme",
            "make",
            "plan",
            "--concept",
            conceptPath,
            "--made-with",
            "a drawing app",
            "--source-type",
            "digitalCreation",
            "--json",
          ],
          env,
          base,
        );
        expect(makePlan.exitCode, makePlan.stderr).toBe(0);
        const makePlanEnv = envelopeFrom(makePlan.stdout);
        expect(makePlanEnv.result.causeCode).toBe("SUCCESS_UNCHANGED");
        const runKey = textIn(makePlanEnv.result.data, "run");
        const makeYes = stringListIn(makePlanEnv.result.data, "yesCommand");

        mkdirSync(join(stateRoot, "hand-in"), { recursive: true });
        writeFileSync(
          join(stateRoot, "hand-in", `${runKey}.png`),
          samplePng(19),
        );

        const made = runRealCli(entry, [...makeYes, "--json"], env, base);
        expect(made.exitCode, made.stderr).toBe(0);
        expect(envelopeFrom(made.stdout).result.causeCode).toBe(
          "SUCCESS_COMPLETED",
        );

        const artifactKey = `art-${runKey}`;
        const artifactFile = join(
          stateRoot,
          "catalogue",
          "artifacts",
          `${artifactKey}.json`,
        );
        const storedArtifact: unknown = JSON.parse(
          readFileSync(artifactFile, "utf8"),
        );
        writeFileSync(
          artifactFile,
          `${JSON.stringify({ ...Object(storedArtifact), stage: "final" }, null, 2)}\n`,
        );

        const secretWords = "tidal-pool-secret-words-7731";
        const reactPlan = runRealCli(
          entry,
          [
            "meme",
            "reaction",
            "plan",
            runKey,
            "--from",
            "recipient",
            "--as",
            "loved",
            "--words",
            secretWords,
            "--json",
          ],
          env,
          base,
        );
        expect(reactPlan.exitCode, reactPlan.stderr).toBe(0);
        const reactPlanEnv = envelopeFrom(reactPlan.stdout);
        expect(reactPlanEnv.result.causeCode).toBe("SUCCESS_UNCHANGED");
        const reactYes = stringListIn(reactPlanEnv.result.data, "yesCommand");

        const recorded = runRealCli(entry, [...reactYes, "--json"], env, base);
        expect(recorded.exitCode, recorded.stderr).toBe(0);
        expect(envelopeFrom(recorded.stdout).result.causeCode).toBe(
          "SUCCESS_COMPLETED",
        );

        const brief = runRealCli(
          entry,
          ["meme", "brief", "--archetype", "dry-wit", "--json"],
          env,
          base,
        );
        expect(brief.exitCode, brief.stderr).toBe(0);
        const briefEnv = envelopeFrom(brief.stdout);
        expect(briefEnv.result.causeCode).toBe("SUCCESS_UNCHANGED");
        expect(fieldIn(briefEnv.result.data, "reactions")).toMatchObject({
          status: "read",
          recipient: { status: "too-early", count: 1 },
          sender: { status: "too-early", count: 0 },
        });

        const reactionFile = join(
          privateFolder,
          "reactions",
          `${artifactKey}.recipient.json`,
        );
        expect(existsSync(reactionFile)).toBe(true);
        expect(readFileSync(reactionFile, "utf8")).toContain(secretWords);

        let scannedOutsidePrivate = 0;
        for (const file of collectAllFiles(base)) {
          if (file.startsWith(`${privateFolder}${sep}`)) continue;
          scannedOutsidePrivate += 1;
          const text = readFileSync(file, "latin1");
          expect(text, file).not.toContain(secretWords);
        }
        expect(scannedOutsidePrivate).toBeGreaterThan(0);
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    },
    journeyMilliseconds,
  );

  test.each(commandEntries)(
    "%s: Promise 4: the released command refuses a private folder inside its own checkout",
    (entry) => {
      const base = testFolder("acs-private-p4-cli-");
      try {
        const stateHome = join(base, "xdg-state");
        const stateRoot = join(stateHome, "agent-content-studio");
        mkdirSync(stateRoot, { recursive: true });
        writeFileSync(
          join(stateRoot, "settings.json"),
          JSON.stringify({
            "private-folder": join(import.meta.dir, "../docs"),
          }),
        );
        const refused = runRealCli(
          entry,
          [
            "meme",
            "reaction",
            "plan",
            "run-made-up",
            "--from",
            "recipient",
            "--as",
            "loved",
            "--json",
          ],
          { HOME: base, XDG_STATE_HOME: stateHome },
          base,
        );
        const { message, result } = envelopeFrom(refused.stdout);
        expect(result.causeCode).toBe("DOMAIN_REACTION_FOLDER");
        expect(message).toContain("outside this tool's repository checkout");
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    },
    journeyMilliseconds,
  );

  test.each(commandEntries)(
    "%s: Promise 5: a broken private-folder Setting does not stop keep check, artifact make, state report, meme make, or --help",
    async (entry) => {
      const studio = skeleton();
      mkdirSync(studio.stateRoot, { recursive: true });
      writeFileSync(
        join(studio.stateRoot, "settings.json"),
        JSON.stringify({
          "keep-folder": "madeUpDriveFolder123",
          "keep-account": "made-up@example.com",
          "private-folder": "../broken-relative",
        }),
      );

      const help = await studio.runPlain(["--help"]);
      expect(help.exitCode, `${help.stderr}${help.stdout}`).toBe(0);

      const report = await studio.run(["state", "report"]);
      expect(report.causeCode).toBe("SUCCESS_UNCHANGED");

      const artKey = await makePreview(studio, "run-broken-pf-1");
      expect(artKey).toBe("art-run-broken-pf-1");

      const keepRes = await studio.run(["keep", "check"]);
      expect(keepRes.causeCode).toBe("SUCCESS_UNCHANGED");

      await setTestSpendingCap(studio.stateRoot);
      const planned = await planMeme(studio, {
        ...madeUpConcept,
        caption: "Unaffected crab",
      });
      const made = await studio.run(planned.yes);
      expect(made.causeCode).toBe("SUCCESS_COMPLETED");

      const base = testFolder("acs-private-p5-cli-");
      try {
        const stateHome = join(base, "xdg-state");
        const cliStateRoot = join(stateHome, "agent-content-studio");
        mkdirSync(cliStateRoot, { recursive: true });
        writeFileSync(join(cliStateRoot, "settings.json"), "{damaged json");
        const cliHelp = runRealCli(
          entry,
          ["--help"],
          { HOME: base, XDG_STATE_HOME: stateHome },
          base,
        );
        expect(cliHelp.exitCode, `${cliHelp.stderr}${cliHelp.stdout}`).toBe(0);
        const cliReport = runRealCli(
          entry,
          ["state", "report", "--json"],
          { HOME: base, XDG_STATE_HOME: stateHome },
          base,
        );
        expect(
          cliReport.exitCode,
          `${cliReport.stderr}${cliReport.stdout}`,
        ).toBe(0);
        expect(envelopeFrom(cliReport.stdout).result.causeCode).toBe(
          "SUCCESS_UNCHANGED",
        );
      } finally {
        rmSync(base, { recursive: true, force: true });
      }
    },
    journeyMilliseconds,
  );
});
