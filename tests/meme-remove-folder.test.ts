import { describe, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PrivateFolderSetting } from "../src/settings/private-folder.ts";
import {
  addReaction,
  makeApprovedMeme,
  planRemove,
  snapshotTree,
} from "./support/meme-remove.ts";
import { stringListIn } from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

const lovedByRecipient = ["--from", "recipient", "--as", "loved"] as const;

const unusable: PrivateFolderSetting = {
  status: "unusable",
  where: "/made-up/settings.json",
  cause: "The private-folder Setting in /made-up/settings.json is not text",
  repair: "Set it to a folder path, then run this command again.",
};

async function memeWithReaction() {
  const privateFolder = testFolder("remove-setting-");
  const inUse: PrivateFolderSetting = { status: "set", path: privateFolder };
  const answers: { now: PrivateFolderSetting; next: PrivateFolderSetting[] } = {
    now: inUse,
    next: [],
  };
  const studio = skeleton({
    privateFolder: () => answers.next.shift() ?? answers.now,
  });
  const { run } = await makeApprovedMeme(studio);
  await addReaction(studio, run, lovedByRecipient);
  const planned = await planRemove(studio, run);
  const copies = () => [
    snapshotTree(privateFolder),
    snapshotTree(join(studio.stateRoot, "catalogue")),
  ];
  const clear = () => {
    rmSync(studio.home, { recursive: true, force: true });
    rmSync(privateFolder, { recursive: true, force: true });
  };
  return { studio, run, planned, privateFolder, inUse, answers, copies, clear };
}

describe("meme remove reads the private folder Setting", () => {
  test("an unusable Setting stops the plan and the removal before anything changes, and the same yes works once it is mended", async () => {
    const given = await memeWithReaction();
    const { studio, run, planned, answers } = given;
    const before = given.copies();
    answers.now = unusable;
    for (const args of [["meme", "remove", "plan", run], planned.yes]) {
      const refused = await studio.run(args);
      expect(refused.causeCode, refused.message).toBe(
        "DOMAIN_STATE_UNREADABLE",
      );
      expect(refused.message).toBe(
        `${unusable.cause}, so nothing was removed. ${unusable.repair}`,
      );
    }
    expect(given.copies()).toEqual(before);
    answers.now = given.inUse;
    const done = await studio.run(planned.yes);
    expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
    expect([...snapshotTree(given.privateFolder).keys()]).toEqual([]);
    given.clear();
  });

  test("a Setting that turns unusable after the first check still stops the removal", async () => {
    const given = await memeWithReaction();
    const before = given.copies();
    given.answers.next = [given.inUse, unusable];
    const refused = await given.studio.run(given.planned.yes);
    expect(refused.causeCode, refused.message).toBe("DOMAIN_STATE_UNREADABLE");
    expect(refused.message).toContain(unusable.cause);
    expect(given.answers.next).toEqual([]);
    expect(given.copies()).toEqual(before);
    given.clear();
  });

  test("the folder named in the real settings file is the one that is cleared", async () => {
    const privateFolder = testFolder("remove-settings-file-");
    const studio = skeleton();
    const { run } = await makeApprovedMeme(studio);
    writeFileSync(
      join(studio.stateRoot, "settings.json"),
      JSON.stringify({ "private-folder": privateFolder }),
    );
    await addReaction(studio, run, lovedByRecipient);
    expect(snapshotTree(privateFolder).size).toBe(1);
    const planned = await planRemove(studio, run);
    const done = await studio.run(planned.yes);
    expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
    expect(snapshotTree(privateFolder).size).toBe(0);
    rmSync(studio.home, { recursive: true, force: true });
    rmSync(privateFolder, { recursive: true, force: true });
  });

  test("with no private folder set, the plan and the result both say that no Reactions were looked for", async () => {
    const studio = skeleton({ privateFolder: null });
    const { run } = await makeApprovedMeme(studio);
    const planned = await planRemove(studio, run);
    const note = `No private folder is set in ${join(studio.stateRoot, "settings.json")}, so no Reactions were looked for.`;
    expect(planned.res.message).toContain(note);
    expect(stringListIn(planned.res.data, "warnings")).toEqual([note]);
    const done = await studio.run(planned.yes);
    expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
    expect(done.message).toContain(note);
    rmSync(studio.home, { recursive: true, force: true });
  });

  test("with a private folder set, nothing says that Reactions were not looked for", async () => {
    const given = await memeWithReaction();
    expect(stringListIn(given.planned.res.data, "warnings")).toEqual([]);
    given.clear();
  });
});
