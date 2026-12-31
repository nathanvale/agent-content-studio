import { expect, test } from "bun:test";
import { copyFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FakeKeep } from "./support/fakes/keep.ts";
import { makePicture, planPromoteMeme } from "./support/meme.ts";
import { makePreview, skeleton } from "./support/skeleton.ts";

test("a picture whose record becomes audio before the lock is taken keeps nothing, and says so", async () => {
  const keep = new FakeKeep();
  const studio = skeleton({ keep });
  try {
    const picture = `art-${await makePicture(studio)}`;
    const audio = await makePreview(studio, "run-audio-1");
    const { yes } = await planPromoteMeme(studio, picture);
    const recordOf = (artifact: string) =>
      join(studio.stateRoot, "catalogue", "artifacts", `${artifact}.json`);
    const good = `${recordOf(picture)}.good`;
    copyFileSync(recordOf(picture), good);
    const ready = keep.ready.bind(keep);
    keep.ready = async () => {
      keep.ready = ready;
      writeFileSync(
        recordOf(picture),
        readFileSync(recordOf(audio), "utf8").replaceAll(audio, picture),
      );
      return ready();
    };
    const refused = await studio.run(yes);
    expect(refused.causeCode).toBe("DOMAIN_STATE_UNREADABLE");
    expect(refused.message).toContain(
      `The record of ${picture} is no longer a meme image.`,
    );
    expect(keep.puts).toEqual([]);

    copyFileSync(good, recordOf(picture));
    expect((await studio.run(yes)).causeCode).toBe("SUCCESS_COMPLETED");
    expect(keep.puts).toHaveLength(1);
  } finally {
    rmSync(studio.home, { recursive: true });
  }
});
