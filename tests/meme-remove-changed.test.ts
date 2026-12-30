import { describe, expect, test } from "bun:test";
import { renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { RunKey } from "../src/artifact/rules.ts";
import { Catalogue } from "../src/catalogue/catalogue.ts";
import { FakeKeep } from "./support/fakes/keep.ts";
import {
  addReaction,
  makeApprovedMeme,
  planRemove,
  snapshotTree,
} from "./support/meme-remove.ts";
import { makePicture, planPromoteMeme } from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

class KeepWithReadyStep extends FakeKeep {
  beforeReady: (() => Promise<void>) | undefined;
  override async ready() {
    await this.beforeReady?.();
    return super.ready();
  }
}

describe("meme remove when something else changed", () => {
  test("a private folder that is away stops the removal before anything changes, and it works once the folder is back", async () => {
    const privateFolder = testFolder("remove-away-");
    const away = `${privateFolder}-away`;
    const studio = skeleton({ privateFolder });
    const meme = await makeApprovedMeme(studio);
    await addReaction(studio, meme.run, [
      "--from",
      "recipient",
      "--as",
      "loved",
    ]);
    const planned = await planRemove(studio, meme.run);
    renameSync(privateFolder, away);
    const before = snapshotTree(join(studio.stateRoot, "catalogue"));
    for (const args of [["meme", "remove", "plan", meme.run], planned.yes]) {
      const refused = await studio.run(args);
      expect(refused.causeCode, refused.message).toBe(
        "DOMAIN_STATE_UNREADABLE",
      );
      expect(refused.message).toContain(privateFolder);
    }
    expect(snapshotTree(join(studio.stateRoot, "catalogue"))).toEqual(before);
    renameSync(away, privateFolder);
    const done = await studio.run(planned.yes);
    expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
    expect([...snapshotTree(privateFolder).keys()]).toEqual([]);
    rmSync(privateFolder, { recursive: true, force: true });
  });

  test("a promote that passed its first checks puts no copy in Drive once a removal has started", async () => {
    const keep = new KeepWithReadyStep();
    const studio = skeleton({ keep });
    const run = RunKey.parse(await makePicture(studio));
    if (!run.ok) throw new Error(run.cause);
    const promote = await planPromoteMeme(studio, `art-${run.value.text}`);
    const removal = await planRemove(studio, run.value.text);
    const catalogue = new Catalogue(join(studio.stateRoot, "catalogue"));
    keep.beforeReady = async () => {
      const found = catalogue.run(run.value);
      if (found.kind !== "found" || found.value.kind !== "active")
        throw new Error("The Run record is not active.");
      await catalogue.writeRun({
        ...found.value,
        removeMark: {
          yes: removal.fingerprint,
          runs: [run.value],
          target: run.value,
          onlyThisTry: false,
          unfinishedCopies: [],
          privateFolder: null,
        },
      });
    };
    const refused = await studio.run(promote.yes);
    expect(refused.causeCode, refused.message).toBe("DOMAIN_RUN_USED");
    expect(refused.message).toContain(removal.fingerprint);
    expect(keep.puts).toEqual([]);
  });
});
