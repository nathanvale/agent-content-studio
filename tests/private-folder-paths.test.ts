import { describe, expect, spyOn, test } from "bun:test";
import * as fileSystem from "node:fs";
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
import { ArtifactKey } from "../src/artifact/rules.ts";
import { readPrivateFolderSetting } from "../src/commands/private-folder-settings.ts";
import * as reactionFolder from "../src/reaction/folder.ts";
import { reactionFolderBlock } from "../src/reaction/folder-check.ts";
import { makeFinalMeme, stringListIn } from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

class ReadOnlyDisk extends Error {
  readonly code = "EROFS";
}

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

  test("another copy of this repository is refused, whichever copy the command runs from", () => {
    const base = testFolder("acs-private-copies-");
    const main = join(base, "main");
    const worktree = join(main, ".worktrees", "one");
    const clone = join(base, "clone");
    const merging = join(base, "merging");
    const earlier = join(base, "earlier");
    const other = join(base, "other-project");
    const nested = join(main, "nested-project");
    const mention = join(base, "mention");
    const named = '{ "name": "agent-content-studio" }';
    for (const [folder, text] of [
      [main, named],
      [worktree, named],
      [clone, named],
      [earlier, '{ "name": "agent-notebook" }'],
      [merging, `{\n"name": "agent-content-studio",\n<<<<<<< HEAD\n`],
      [nested, '{ "name": "nested" }'],
      [
        mention,
        '{ "name": "mention", "author": { "name": "agent-notebook" } }',
      ],
      [other, '{ "name": "other", "about": "agent-content-studio" }'],
    ] as const) {
      mkdirSync(join(folder, "notes"), { recursive: true });
      writeFileSync(join(folder, "package.json"), text);
    }
    const studio = join(base, "studio");
    mkdirSync(join(studio, "reactions"), { recursive: true });
    writeFileSync(join(studio, "reactions", "package.json"), named);
    for (const folder of [
      main,
      join(main, "notes"),
      join(main, "not-yet"),
      join(clone, "notes"),
      join(merging, "notes"),
      join(earlier, "notes"),
      join(nested, "notes"),
      studio,
    ]) {
      const read = settingFor(base, worktree, folder);
      expect(read.status, folder).toBe("unusable");
      if (read.status === "unusable")
        expect(read.cause).toContain("copy of this tool's repository");
    }
    for (const allowed of [join(other, "notes"), join(mention, "notes")])
      expect(settingFor(base, worktree, allowed)).toEqual({
        status: "set",
        path: allowed,
      });
    rmSync(base, { recursive: true, force: true });
  });

  test("a folder whose package.json is there but cannot be read is refused, naming that file", () => {
    const base = testFolder("acs-private-unclear-");
    const checkout = join(base, "checkout");
    const project = join(base, "project");
    const notes = join(project, "notes");
    const file = join(project, "package.json");
    const elsewhere = join(base, "elsewhere.json");
    mkdirSync(checkout);
    mkdirSync(notes, { recursive: true });
    writeFileSync(elsewhere, '{ "name": "agent-content-studio" }');
    const refused = () => {
      const read = settingFor(base, checkout, notes);
      expect(read.status).toBe("unusable");
      if (read.status === "unusable") {
        expect(read.cause).toContain(`${file} cannot be read`);
        expect(read.repair).toContain(
          `Check ${file}: it must be one regular file`,
        );
      }
      rmSync(file, { recursive: true });
    };
    writeFileSync(file, "{}");
    chmodSync(file, 0o000);
    refused();
    symlinkSync(elsewhere, file);
    refused();
    symlinkSync(join(base, "nowhere"), file);
    refused();
    mkdirSync(file);
    refused();
    writeFileSync(file, " ".repeat(1024 * 1024 + 1));
    refused();
    expect(settingFor(base, checkout, notes).status).toBe("set");
    rmSync(base, { recursive: true, force: true });
  });

  test("a parent folder that cannot be listed and holds no package.json is still allowed", () => {
    const base = testFolder("acs-private-quiet-");
    const checkout = join(base, "checkout");
    const quiet = join(base, "quiet");
    const notes = join(quiet, "notes");
    mkdirSync(checkout);
    mkdirSync(notes, { recursive: true });
    chmodSync(quiet, 0o311);
    try {
      expect(settingFor(base, checkout, notes).status).toBe("set");
    } finally {
      chmodSync(quiet, 0o700);
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("a checkout named through a link is still recognised", () => {
    const base = testFolder("acs-private-way-");
    const checkout = join(base, "checkout");
    const way = join(base, "way");
    mkdirSync(checkout);
    symlinkSync(checkout, way);
    expect(settingFor(base, way, checkout).status).toBe("unusable");
    rmSync(base, { recursive: true, force: true });
  });

  test("a folder replaced by a link after the last check is not written through", () => {
    const base = realpathSync(testFolder("acs-private-replaced-"));
    const other = join(base, "other");
    const agreed = join(base, "agreed");
    mkdirSync(other);
    symlinkSync(other, agreed);
    const artifact = ArtifactKey.parse("art-run-made-up");
    if (!artifact.ok) throw new Error(artifact.cause);
    const written = reactionFolder.writeReaction(agreed, {
      kind: "running-gag",
      version: 1,
      artifact: artifact.value,
      imageSha256: "a".repeat(64),
      runningGag: true,
    });
    expect(written).toMatchObject({ ok: false, kind: "refused" });
    expect(existsSync(join(other, "reactions"))).toBe(false);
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

  test("a link that passes through a locked folder and back names the locked folder", () => {
    const base = realpathSync(testFolder("acs-private-back-"));
    const locked = join(base, "locked");
    const link = join(base, "link");
    mkdirSync(locked);
    symlinkSync("locked/../link", link);
    chmodSync(locked, 0o600);
    try {
      expect(reactionFolderBlock(link)).toEqual({
        kind: "no-permission",
        path: locked,
        needs: "open",
      });
    } finally {
      chmodSync(locked, 0o700);
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("a link in a folder that cannot be listed still gets a permission refusal", () => {
    const base = realpathSync(testFolder("acs-private-unlisted-"));
    const locked = join(base, "locked");
    const unlisted = join(base, "unlisted");
    const link = join(unlisted, "link");
    mkdirSync(join(locked, "studio"), { recursive: true });
    mkdirSync(unlisted);
    const relative = join(unlisted, "relative");
    symlinkSync(join(locked, "studio"), link);
    symlinkSync("../locked/studio", relative);
    chmodSync(locked, 0o600);
    chmodSync(unlisted, 0o311);
    try {
      expect(reactionFolderBlock(link)).toEqual({
        kind: "no-permission",
        path: locked,
        needs: "open",
      });
      expect(reactionFolderBlock(relative)).toEqual({
        kind: "no-permission",
        path: `${unlisted}/../locked`,
        needs: "open",
      });
    } finally {
      chmodSync(unlisted, 0o700);
      chmodSync(locked, 0o700);
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("a reactions folder on a read-only disk is refused with the disk's own code", () => {
    const base = testFolder("acs-private-disk-");
    const reactions = join(base, "reactions");
    mkdirSync(reactions);
    const { accessSync } = fileSystem;
    const access = spyOn(fileSystem, "accessSync").mockImplementation(
      (path, mode) => {
        if (path === reactions) throw new ReadOnlyDisk();
        accessSync(path, mode);
      },
    );
    try {
      expect(reactionFolderBlock(base)).toEqual({
        kind: "refused",
        path: reactions,
        code: "EROFS",
      });
    } finally {
      access.mockRestore();
      rmSync(base, { recursive: true, force: true });
    }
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
