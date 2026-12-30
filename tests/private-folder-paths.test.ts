import { describe, expect, spyOn, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { readPrivateFolderSetting } from "../src/commands/private-folder-settings.ts";
import * as reactionFolder from "../src/reaction/folder.ts";
import { reactionFolderBlock } from "../src/reaction/folder-check.ts";
import { makeFinalMeme, stringListIn } from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

const answer = ["--from", "recipient", "--as", "loved"] as const;

function settingFor(base: string, checkout: string, privateFolder: string) {
  const stateRoot = join(base, "state");
  mkdirSync(stateRoot, { recursive: true });
  writeFileSync(
    join(stateRoot, "settings.json"),
    JSON.stringify({ "private-folder": privateFolder }),
  );
  return readPrivateFolderSetting(stateRoot, checkout);
}

describe("a private folder never leads into the checkout", () => {
  test("a private folder whose reactions folder is the checkout, or links into it, is refused", () => {
    const base = testFolder("acs-private-parent-");
    const checkout = join(base, "studio", "reactions");
    const linked = join(base, "linked");
    mkdirSync(checkout, { recursive: true });
    mkdirSync(linked);
    symlinkSync(checkout, join(linked, "reactions"));
    for (const folder of [join(base, "studio"), linked]) {
      const read = settingFor(base, checkout, folder);
      expect(read.status, folder).toBe("unusable");
      if (read.status === "unusable")
        expect(read.cause).toContain("inside this tool's repository checkout");
    }
    rmSync(base, { recursive: true, force: true });
  });

  test("a folder behind a locked folder in the checkout is refused for its place, not its permission", () => {
    const base = testFolder("acs-private-hidden-");
    const checkout = join(base, "checkout");
    const locked = join(checkout, "locked");
    mkdirSync(join(locked, "inner"), { recursive: true });
    chmodSync(locked, 0o600);
    try {
      const read = settingFor(base, checkout, join(locked, "inner"));
      expect(read.status).toBe("unusable");
    } finally {
      chmodSync(locked, 0o700);
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("a link moved after the last check still saves to the folder the yes covers", async () => {
    const base = testFolder("acs-private-moved-");
    const agreed = join(base, "agreed");
    const other = join(base, "other");
    const link = join(base, "link");
    mkdirSync(agreed);
    mkdirSync(other);
    symlinkSync(agreed, link);
    const studio = skeleton({ privateFolder: link });
    const meme = await makeFinalMeme(studio, "Moved link crab");
    const plan = await studio.run([
      "meme",
      "reaction",
      "plan",
      meme.run,
      ...answer,
    ]);
    const { writeReaction } = reactionFolder;
    const write = spyOn(reactionFolder, "writeReaction").mockImplementation(
      (folder, reaction) => {
        rmSync(link);
        symlinkSync(other, link);
        return writeReaction(folder, reaction);
      },
    );
    try {
      const saved = await studio.run(stringListIn(plan.data, "yesCommand"));
      expect(write).toHaveBeenCalledTimes(1);
      expect(saved.causeCode, saved.message).toBe("SUCCESS_COMPLETED");
      expect(existsSync(join(agreed, "reactions"))).toBe(true);
      expect(existsSync(join(other, "reactions"))).toBe(false);
    } finally {
      write.mockRestore();
      rmSync(base, { recursive: true, force: true });
    }
  });
});

describe("a refusal names the path to mend", () => {
  test("a dead link written with a trailing slash is still a dead link", () => {
    const base = testFolder("acs-private-slash-");
    const dead = join(base, "dead");
    symlinkSync(join(base, "nowhere"), dead);
    expect(reactionFolderBlock(`${dead}/`)).toEqual({
      kind: "dead-link",
      path: dead,
    });
    rmSync(base, { recursive: true, force: true });
  });

  test("a link to a folder behind a locked one names the locked one, and opening it is enough", () => {
    const base = realpathSync(testFolder("acs-private-behind-"));
    const locked = join(base, "locked");
    const link = join(base, "link");
    mkdirSync(join(locked, "studio"), { recursive: true });
    symlinkSync("locked/studio", link);
    chmodSync(locked, 0o600);
    try {
      expect(reactionFolderBlock(link)).toEqual({
        kind: "no-permission",
        path: locked,
        needs: "open",
      });
    } finally {
      chmodSync(locked, 0o700);
    }
    expect(reactionFolderBlock(link)).toBeNull();
    rmSync(base, { recursive: true, force: true });
  });

  test("a linked reactions folder is refused as a link, whatever its permissions, and a file there is named", async () => {
    const base = testFolder("acs-private-linked-");
    const target = join(base, "target");
    const folder = join(base, "folder");
    const reactions = join(folder, "reactions");
    mkdirSync(target);
    mkdirSync(folder);
    symlinkSync(target, reactions);
    chmodSync(target, 0o500);
    const studio = skeleton({ privateFolder: folder });
    const meme = await makeFinalMeme(studio, "Linked reactions crab");
    try {
      const refused = await studio.run([
        "meme",
        "reaction",
        "plan",
        meme.run,
        ...answer,
      ]);
      expect(refused.causeCode).toBe("DOMAIN_REACTION_FOLDER");
      expect(refused.message).toContain("symbolic link");
    } finally {
      chmodSync(target, 0o700);
    }
    rmSync(reactions);
    writeFileSync(reactions, "plain");
    expect(reactionFolderBlock(folder)).toEqual({
      kind: "not-folder",
      path: reactions,
    });
    rmSync(base, { recursive: true, force: true });
  });
});
