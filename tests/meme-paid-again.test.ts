import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { decideReserve } from "../src/spending/rules.ts";
import { planRemove } from "./support/meme-remove.ts";
import { planMeme, setTestSpendingCap } from "./support/meme.ts";
import { createPictureBytes } from "./support/picture-bytes.ts";
import { pictureProgramSetup } from "./support/picture-program-setup.ts";
import { skeleton } from "./support/skeleton.ts";

async function plannedMeme() {
  const program = pictureProgramSetup();
  const studio = skeleton({ imageStudioPort: () => program.studio });
  await setTestSpendingCap(studio.stateRoot);
  const { yes, run } = await planMeme(studio);
  return {
    program,
    make: () => studio.run(yes),
    remove: async () => studio.run((await planRemove(studio, run)).yes),
    spending: async () => (await studio.run(["spending", "show"])).message,
    runFolder: join(program.picturesFolder, run),
    cleanup: () => {
      program.cleanup();
      rmSync(studio.home, { recursive: true, force: true });
    },
  };
}

const losses: readonly [string, (runFolder: string) => void][] = [
  [
    "its sent mark and result are gone",
    (at) => {
      rmSync(join(at, "sent"));
      rmSync(join(at, "result.json"));
    },
  ],
  ["its whole folder is gone", (at) => rmSync(at, { recursive: true })],
];

describe("a meme is never paid for twice", () => {
  test.each(losses)(
    "a Run in doubt is not sent again when %s",
    async (_name, lose) => {
      const meme = await plannedMeme();
      try {
        meme.program.answerWith(() => {
          throw new Error("connection lost");
        });
        expect(await meme.make()).toMatchObject({
          causeCode: "DOMAIN_IMAGE_IN_DOUBT",
        });
        const owed = await meme.spending();
        lose(meme.runFolder);
        const again = await meme.make();
        expect(again.causeCode).toBe("DOMAIN_SPENDING_REFUSED");
        expect(again.message).toContain("Nothing was sent now.");
        expect(again.message).toContain("look at the Studio's own usage page");
        expect(meme.program.requests()).toBe(1);
        expect(await meme.spending()).toBe(owed);
      } finally {
        meme.cleanup();
      }
    },
  );

  test("a file this tool cannot use is kept as it came, and the message says where", async () => {
    const meme = await plannedMeme();
    try {
      const tooWide = createPictureBytes({
        width: 8200,
        height: 2,
        colorType: 6,
        bitDepth: 8,
        interlace: 0,
        seed: 1,
      });
      meme.program.answerWith(() =>
        Response.json({
          data: [{ b64_json: Buffer.from(tooWide).toString("base64") }],
        }),
      );
      const made = await meme.make();
      const kept = join(meme.runFolder, "unusable.png");
      expect(made).toMatchObject({ causeCode: "DOMAIN_IMAGE_NOT_DRAWN" });
      expect(made.message).toContain(`kept at ${kept}`);
      expect(new Uint8Array(readFileSync(kept))).toEqual(
        new Uint8Array(tooWide),
      );
      await meme.make();
      expect(meme.program.requests()).toBe(1);
      expect((await meme.remove()).causeCode).toBe("SUCCESS_COMPLETED");
      expect(existsSync(kept)).toBe(false);
    } finally {
      meme.cleanup();
    }
  });
});

test.each(["in-doubt", "done", "failed", "blocked"] as const)(
  "a Run that ended as %s never reserves again, before or after a reset",
  (ending) => {
    for (const resets of [[], [{ fromOrder: 5 }]]) {
      const decided = decideReserve({
        cap: 100_000,
        resets,
        runs: [],
        run: "run-ended",
        existing: {
          order: 1,
          day: "2026-12-15",
          month: "2026-12",
          reserveCost: 10,
          settleCost: 10,
          ending,
          causeCode: null,
        },
        cost: 10,
        day: "2026-12-15",
        month: "2026-12",
      });
      expect(decided.ok).toBe(false);
      expect(decided.ok ? "" : decided.message).toContain(
        "look at the Studio's own usage page",
      );
    }
  },
);
