import { expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { ArtifactKey } from "../src/artifact/rules.ts";
import { Catalogue } from "../src/catalogue/catalogue.ts";
import { memeImageFinal } from "../src/commands/meme-final.ts";
import { makePicture, planPromoteMeme } from "./support/meme.ts";
import { makePreview, skeleton } from "./support/skeleton.ts";

test("a record that became another kind before the lock keeps nothing, and says so", async () => {
  const studio = skeleton();
  try {
    const picture = `art-${await makePicture(studio)}`;
    const { yes } = await planPromoteMeme(studio, picture);
    await makePreview(studio, "run-audio-1");
    const catalogue = new Catalogue(join(studio.stateRoot, "catalogue"));
    const recordOf = (text: string) => {
      const key = ArtifactKey.parse(text);
      const read = key.ok ? catalogue.artifact(key.value) : undefined;
      if (read?.kind !== "found") throw new Error(`${text} has no record`);
      return read.value;
    };
    const preview = recordOf(picture);
    if (preview.kind !== "meme-image") throw new Error("not a picture");
    const planned = memeImageFinal(catalogue, preview, yes.at(-1));
    if (!planned.ok) throw new Error(planned.message);
    const started = await planned.start();
    if (!started.ok) throw new Error(started.message);
    const effects: string[] = [];
    const result = await started.step(
      {
        record: (effect) => Promise.reject(new Error(effect)),
        notNeeded: ({ effect }) => {
          effects.push(effect);
          return Promise.resolve();
        },
      },
      recordOf("art-run-audio-1"),
    );
    expect(result).toEqual({
      ending: {
        kind: "refused",
        causeCode: "DOMAIN_STATE_UNREADABLE",
        message: `The record of ${picture} is no longer a meme image.`,
      },
      made: null,
    });
    expect(effects).toEqual([]);
  } finally {
    rmSync(studio.home, { recursive: true });
  }
});
