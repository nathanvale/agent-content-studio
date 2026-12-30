import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  privateFolderWith,
  privateLooks,
  raincoatConcept,
} from "./support/private-packs.ts";
import { testFolder } from "./support/test-folder.ts";

test.each(["src/cli.ts", "dist/agent-content-studio.mjs"])(
  "%s reads private Packs from the folder the private-folder Setting names",
  (entry) => {
    const home = testFolder("private-packs-cli-");
    const stateRoot = join(home, "state", "agent-content-studio");
    mkdirSync(stateRoot, { recursive: true });
    const privateFolder = privateFolderWith();
    writeFileSync(
      join(stateRoot, "settings.json"),
      JSON.stringify({ "private-folder": privateFolder }),
    );
    const concept = join(home, "concept.json");
    writeFileSync(concept, JSON.stringify(raincoatConcept));
    const child = Bun.spawnSync(
      [
        process.execPath,
        "--no-env-file",
        join(import.meta.dir, "..", entry),
        "meme",
        "make",
        "plan",
        "--concept",
        concept,
        "--archetype",
        "raincoat-ink",
        "--made-with",
        "a drawing app",
        "--source-type",
        "digitalCreation",
        "--json",
      ],
      {
        cwd: home,
        env: {
          PATH: process.env.PATH,
          HOME: home,
          XDG_STATE_HOME: join(home, "state"),
          XDG_CONFIG_HOME: join(home, "config"),
          XDG_CACHE_HOME: join(home, "cache"),
          XDG_DATA_HOME: join(home, "data"),
        },
        timeout: 20_000,
      },
    );
    const shown = child.stdout.toString();
    expect(child.exitCode, child.stderr.toString()).toBe(0);
    expect(shown).toContain(privateLooks);
    expect(shown).not.toContain(privateFolder);
  },
  30_000,
);
