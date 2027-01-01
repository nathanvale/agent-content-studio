import { expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import {
  fieldIn,
  handInFlags,
  madeUpConcept,
  setTestSpendingCap,
  stringListIn,
  textIn,
} from "./support/meme.ts";
import { testFolder } from "./support/test-folder.ts";

const repoRoot = resolve(import.meta.dir, "..");
const program = "/a/system/folder/picture-program";

async function commandBesideCredentials(entry: string) {
  const home = testFolder("image-setting-cli-");
  const stateRoot = join(home, "state", "agent-content-studio");
  const bin = join(home, "bin");
  const started = join(home, "started.txt");
  mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
  mkdirSync(bin);
  writeFileSync(
    join(bin, "credentials"),
    `#!/bin/sh\nprintf '%s\\n' "$*" >> '${started}'\nprintf '%s' '{"message":"said","result":{"causeCode":"SUCCESS_COMPLETED"}}'\n`,
  );
  chmodSync(join(bin, "credentials"), 0o755);
  writeFileSync(join(home, "concept.json"), JSON.stringify(madeUpConcept));
  await setTestSpendingCap(stateRoot);
  const run = (argv: readonly string[]) => {
    const ran = Bun.spawnSync(
      [process.execPath, join(repoRoot, entry), ...argv, "--json"],
      {
        cwd: home,
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH ?? ""}`,
          HOME: home,
          XDG_STATE_HOME: join(home, "state"),
          XDG_CONFIG_HOME: join(home, "config"),
          XDG_CACHE_HOME: join(home, "cache"),
        },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        timeout: 20_000,
      },
    );
    const answer: unknown = JSON.parse(ran.stdout.toString());
    const result: unknown = Reflect.get(Object(answer), "result");
    return {
      message: textIn(answer, "message"),
      causeCode: textIn(result, "causeCode"),
      data: fieldIn(result, "data"),
    };
  };
  return {
    planThenYes: (flags: readonly string[]) => {
      const plan = run([
        "meme",
        "make",
        "plan",
        "--concept",
        "concept.json",
        ...flags,
      ]);
      return run(stringListIn(plan.data, "yesCommand"));
    },
    turnOn: () => {
      writeFileSync(
        join(stateRoot, "settings.json"),
        JSON.stringify({ "picture-program": program }),
      );
    },
    started: () => (existsSync(started) ? readFileSync(started, "utf8") : ""),
    cleanup: () => {
      rmSync(home, { recursive: true, force: true });
    },
  };
}

test.each(["src/cli.ts", "dist/agent-content-studio.mjs"])(
  "%s starts no program for a meme until the picture-program Setting names one, then starts credentials once",
  async (entry) => {
    const command = await commandBesideCredentials(entry);
    try {
      const waiting = command.planThenYes(handInFlags);
      expect(waiting.causeCode).toBe("DOMAIN_IMAGE_WAITING");
      expect(command.started()).toBe("");

      command.turnOn();
      const refused = command.planThenYes([]);
      expect(refused.message).toContain("stopped before sending");
      expect(command.started()).toBe(
        `exec --label openai-image-key --program ${program} --json\n`,
      );
    } finally {
      command.cleanup();
    }
  },
  30_000,
);
