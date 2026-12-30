import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { makeFinalMeme, stringListIn, textIn } from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

const answer = ["--from", "recipient", "--as", "loved"] as const;

describe("private folder refusals whose repair works", () => {
  const modes = [
    {
      title: "the private folder cannot be opened",
      locked: "studio",
      mode: 0o600,
      repaired: 0o700,
    },
    {
      title: "the folder above it cannot be opened",
      locked: ".",
      mode: 0o600,
      repaired: 0o700,
    },
    {
      title: "the private folder is read-only",
      locked: "studio",
      mode: 0o500,
      repaired: 0o700,
    },
    {
      title: "the reactions folder is read-only",
      locked: "studio/reactions",
      mode: 0o500,
      repaired: 0o700,
    },
  ] as const;
  for (const { title, locked, mode, repaired } of modes)
    test(`when ${title}, the Plan names that folder, and its repair lets the Reaction be saved`, async () => {
      const base = join(testFolder("acs-private-repair-"), "above");
      const folder = join(base, "studio");
      mkdirSync(join(folder, "reactions"), { recursive: true, mode: 0o700 });
      const lockedPath = join(base, locked);
      const studio = skeleton({ privateFolder: folder });
      const meme = await makeFinalMeme(studio, `Repair crab ${title}`);
      chmodSync(lockedPath, mode);
      try {
        const refused = await studio.run([
          "meme",
          "reaction",
          "plan",
          meme.run,
          ...answer,
        ]);
        expect(refused.causeCode).toBe("DOMAIN_REACTION_FOLDER");
        expect(refused.message.split(/[ ,]/)).toContain(lockedPath);
      } finally {
        chmodSync(lockedPath, repaired);
      }
      const plan = await studio.run([
        "meme",
        "reaction",
        "plan",
        meme.run,
        ...answer,
      ]);
      const saved = await studio.run(stringListIn(plan.data, "yesCommand"));
      expect(saved.causeCode, saved.message).toBe("SUCCESS_COMPLETED");
      rmSync(base, { recursive: true, force: true });
    });

  test("a folder made read-only after the Plan refuses the yes, and leaves no unfinished change", async () => {
    const folder = testFolder("acs-private-late-");
    let calls = 0;
    const studio = skeleton({
      privateFolder: () => {
        calls += 1;
        if (calls === 3) chmodSync(folder, 0o500);
        return { status: "set", path: folder };
      },
    });
    const meme = await makeFinalMeme(studio, "Late lock crab");
    calls = 0;
    try {
      const plan = await studio.run([
        "meme",
        "reaction",
        "plan",
        meme.run,
        ...answer,
      ]);
      const refused = await studio.run(stringListIn(plan.data, "yesCommand"));
      expect(calls).toBe(3);
      expect(refused.causeCode, refused.message).toBe("DOMAIN_REACTION_FOLDER");
      expect(existsSync(join(folder, "reactions"))).toBe(false);
    } finally {
      chmodSync(folder, 0o700);
      rmSync(folder, { recursive: true, force: true });
    }
  });

  test("a dead link, a file on the way and a link loop each name the path to mend", async () => {
    const base = testFolder("acs-private-odd-");
    const dead = join(base, "dead");
    const file = join(base, "file");
    const loop = join(base, "loop");
    symlinkSync(join(base, "nowhere"), dead);
    writeFileSync(file, "plain");
    symlinkSync(loop, loop);
    const messageFor = async (path: string) => {
      const studio = skeleton({ privateFolder: path });
      const refused = await studio.run([
        "meme",
        "reaction",
        "plan",
        "run-made-up",
        ...answer,
      ]);
      expect(refused.causeCode).toBe("DOMAIN_REACTION_FOLDER");
      return refused.message;
    };
    expect(await messageFor(dead)).toContain(`${dead} is a link to something`);
    expect(await messageFor(join(file, "studio"))).toContain(
      `${file} is not a folder`,
    );
    expect(await messageFor(loop)).toContain(`${loop} cannot be used (ELOOP)`);
    rmSync(base, { recursive: true, force: true });
  });

  test("the Plan names the folder that the yes covers", async () => {
    const folder = testFolder("acs-private-named-");
    const studio = skeleton({ privateFolder: folder });
    const meme = await makeFinalMeme(studio, "Named folder crab");
    const plan = await studio.run([
      "meme",
      "reaction",
      "plan",
      meme.run,
      ...answer,
    ]);
    const named = textIn(plan.data, "privateFolder");
    expect(named).toEndWith(folder);
    expect(plan.message).toContain(named);
    rmSync(folder, { recursive: true, force: true });
  });
});
