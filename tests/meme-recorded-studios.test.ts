import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { takeFileLock } from "agent-cli-kernel/file-lock";
import { RunKey } from "../src/artifact/rules.ts";
import { Catalogue } from "../src/catalogue/catalogue.ts";
import {
  imageStudioFor,
  recordedImageStudiosFor,
} from "../src/commands/image-studio-wiring.ts";
import { handedInPathFor } from "../src/handed-in/image-studio.ts";
import { PictureProgramStudio } from "../src/image-studio/image-studio.ts";
import { resultRecordJson } from "../src/image-studio/result-rules.ts";
import {
  requestRecordFrom,
  requestRecordJson,
} from "../src/image-studio/rules.ts";
import {
  drawRunEntryName,
  drawRunRecordJson,
  programLockPath,
} from "../src/image-studio/studio-lock.ts";
import { sha256Of } from "../src/keep/rules.ts";
import { planRemove } from "./support/meme-remove.ts";
import {
  madeUpConcept,
  samplePng,
  setTestSpendingCap,
} from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";

const folders: string[] = [];
const program = "/a/system/folder/picture-program";
const picture = samplePng(5);

afterEach(() => {
  for (const folder of folders.splice(0))
    rmSync(folder, { recursive: true, force: true });
});

function writeDrawnRunFolder(
  stateRoot: string,
  runKey: RunKey,
  state: "done" | "drawing",
): { readonly runFolder: string; readonly release?: () => void } {
  const pictures = join(stateRoot, "pictures");
  mkdirSync(pictures, { recursive: true, mode: 0o700 });
  const runFolder = join(pictures, runKey.text);
  mkdirSync(runFolder, { recursive: true, mode: 0o700 });
  const request = {
    run: runKey,
    caption: madeUpConcept.caption,
    prompt: "made-up prompt",
    size: madeUpConcept.size,
    quality: "medium" as const,
    references: [] as const,
  };
  const requestBytes = new TextEncoder().encode(
    JSON.stringify(requestRecordJson(requestRecordFrom(request))),
  );
  writeFileSync(join(runFolder, "request.json"), requestBytes, { mode: 0o600 });
  if (state === "done") {
    writeFileSync(join(runFolder, "picture.png"), picture, { mode: 0o600 });
    writeFileSync(
      join(runFolder, "result.json"),
      JSON.stringify(
        resultRecordJson({
          version: 1,
          run: runKey,
          requestSha256: sha256Of(requestBytes),
          bodySha256: sha256Of(requestBytes),
          promptSha256: sha256Of(new TextEncoder().encode(request.prompt)),
          captionSha256: sha256Of(new TextEncoder().encode(request.caption)),
          referenceSha256s: [],
          openAiRequestId: "req-made-up",
          model: "gpt-image-1.5",
          outcome: {
            kind: "done",
            pictureSha256: sha256Of(picture),
            costUsCents: 7,
            costFrom: "usage",
            tokens: null,
          },
        }),
      ),
      { mode: 0o600 },
    );
    return { runFolder };
  }
  writeFileSync(
    join(pictures, drawRunEntryName),
    JSON.stringify(drawRunRecordJson(runKey)),
  );
  const lock = takeFileLock(programLockPath(pictures));
  if (lock.status !== "taken")
    throw new Error(`Expected program lock, got ${lock.status}`);
  return { runFolder, release: () => lock.lock.release() };
}

async function seedDrawnTry(
  stateRoot: string,
  runId: string,
  options: {
    readonly folderState: "done" | "drawing";
    readonly openSpending?: boolean;
  },
): Promise<{ readonly runFolder: string; readonly release?: () => void }> {
  const cat = new Catalogue(join(stateRoot, "catalogue"));
  const parsed = RunKey.parse(runId);
  if (!parsed.ok) throw new Error(parsed.cause);
  await cat.writeRun({
    kind: "active",
    run: parsed.value,
    requestSha256: "a".repeat(64),
    askedBy: "sam",
    imageStudio: { kind: "studio", studio: "openai" },
    spending: {
      order: 1,
      day: "2026-12-15",
      month: "2026-12",
      reserveCost: 70_000,
      settleCost: options.openSpending === true ? null : 70_000,
      ending: options.openSpending === true ? null : "done",
      causeCode: null,
    },
  });
  return writeDrawnRunFolder(stateRoot, parsed.value, options.folderState);
}

async function seedHandedInTry(
  stateRoot: string,
  runId: string,
): Promise<string> {
  const cat = new Catalogue(join(stateRoot, "catalogue"));
  const parsed = RunKey.parse(runId);
  if (!parsed.ok) throw new Error(parsed.cause);
  await cat.writeRun({
    kind: "active",
    run: parsed.value,
    requestSha256: "b".repeat(64),
    askedBy: "sam",
    imageStudio: {
      kind: "hand-in",
      madeWith: "made-up tool",
      digitalSourceType: "trainedAlgorithmicMedia",
    },
  });
  const handInPath = handedInPathFor(join(stateRoot, "hand-in"), parsed.value);
  mkdirSync(join(stateRoot, "hand-in"), { recursive: true });
  writeFileSync(handInPath, picture);
  return handInPath;
}

function realStudiosSkeleton(
  setting: "openai" | "hand-in" | "damaged",
  options: { readonly privateFolder?: null } = {},
) {
  const cli = skeleton({
    ...(options.privateFolder === undefined
      ? {}
      : { privateFolder: options.privateFolder }),
    imageStudioAdapter: (stateRoot) => {
      mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
      if (setting === "openai") {
        writeFileSync(
          join(stateRoot, "settings.json"),
          JSON.stringify({ "picture-program": program }),
        );
      } else if (setting === "damaged") {
        writeFileSync(
          join(stateRoot, "settings.json"),
          '{ "picture-program": "/a/system/picture-program", }',
        );
      }
      return imageStudioFor(stateRoot, null);
    },
    recordedImageStudios: (stateRoot) => recordedImageStudiosFor(stateRoot),
    initialNow: Date.UTC(2026, 11, 15, 10, 0, 0),
  });
  folders.push(cli.home);
  return cli;
}

describe("look, remove and give-up follow each Run record's own Studio", () => {
  test("handed-in meme can be looked at and removed while OpenAI is on, keeping the handed-in file", async () => {
    const cli = realStudiosSkeleton("openai");
    const handInPath = await seedHandedInTry(cli.stateRoot, "run-handin-1");

    const looked = await cli.run(["meme", "look", "run-handin-1"]);
    expect(looked.causeCode, looked.message).toBe("SUCCESS_UNCHANGED");

    const planned = await planRemove(cli, "run-handin-1");
    expect(JSON.stringify(planned.res.data)).toContain(handInPath);
    const removed = await cli.run(planned.yes);
    expect(removed.causeCode, removed.message).toBe("SUCCESS_COMPLETED");
    expect(existsSync(handInPath)).toBe(true);
  });

  test("drawn meme can be looked at and removed while OpenAI is off, deleting its Run folder", async () => {
    const cli = realStudiosSkeleton("hand-in");
    const { runFolder } = await seedDrawnTry(cli.stateRoot, "run-drawn-1", {
      folderState: "done",
    });

    const looked = await cli.run(["meme", "look", "run-drawn-1"]);
    expect(looked.causeCode, looked.message).toBe("SUCCESS_UNCHANGED");

    const planned = await planRemove(cli, "run-drawn-1");
    const removed = await cli.run(planned.yes);
    expect(removed.causeCode, removed.message).toBe("SUCCESS_COMPLETED");
    expect(existsSync(runFolder)).toBe(false);
  });

  test.each([
    ["openai", "drawn"],
    ["openai", "handed-in"],
    ["hand-in", "drawn"],
    ["hand-in", "handed-in"],
  ] as const)(
    "under the %s Setting, a mixed meme whose first try was %s is removed whole",
    async (setting, first) => {
      const second = "run-mix-1-try-2";
      const cli = realStudiosSkeleton(setting);
      const { runFolder } = await seedDrawnTry(
        cli.stateRoot,
        first === "drawn" ? "run-mix-1" : second,
        { folderState: "done" },
      );
      const handInPath = await seedHandedInTry(
        cli.stateRoot,
        first === "drawn" ? second : "run-mix-1",
      );

      const planned = await planRemove(cli, "run-mix-1");
      expect(JSON.stringify(planned.res.data)).toContain(handInPath);
      const removed = await cli.run(planned.yes);
      expect(removed.causeCode, removed.message).toBe("SUCCESS_COMPLETED");
      expect(existsSync(runFolder)).toBe(false);
      expect(existsSync(handInPath)).toBe(true);
    },
  );

  test("with a trailing comma in settings.json, meme look and meme remove still work for both drawn and handed-in memes", async () => {
    const cli = realStudiosSkeleton("damaged", { privateFolder: null });
    const { runFolder } = await seedDrawnTry(cli.stateRoot, "run-dmg-drawn", {
      folderState: "done",
    });
    const handInPath = await seedHandedInTry(cli.stateRoot, "run-dmg-handin");

    expect((await cli.run(["meme", "look", "run-dmg-drawn"])).causeCode).toBe(
      "SUCCESS_UNCHANGED",
    );
    expect((await cli.run(["meme", "look", "run-dmg-handin"])).causeCode).toBe(
      "SUCCESS_UNCHANGED",
    );

    const pDrawn = await planRemove(cli, "run-dmg-drawn");
    expect((await cli.run(pDrawn.yes)).causeCode).toBe("SUCCESS_COMPLETED");
    expect(existsSync(runFolder)).toBe(false);

    const pHandIn = await planRemove(cli, "run-dmg-handin");
    expect((await cli.run(pHandIn.yes)).causeCode).toBe("SUCCESS_COMPLETED");
    expect(existsSync(handInPath)).toBe(true);
  });

  test.each(["openai", "hand-in"] as const)(
    "a drawn try that is still drawing stops removal of a mixed meme before anything changes under %s Setting",
    async (setting) => {
      const cli = realStudiosSkeleton(setting);
      const seeded = await seedDrawnTry(cli.stateRoot, "run-busy-1", {
        folderState: "drawing",
      });
      try {
        const handInPath = await seedHandedInTry(
          cli.stateRoot,
          "run-busy-1-try-2",
        );

        const planned = await planRemove(cli, "run-busy-1");
        const refused = await cli.run(planned.yes);
        expect(refused.causeCode, refused.message).toBe("DOMAIN_CHANGE_HELD");
        expect(existsSync(seeded.runFolder)).toBe(true);
        expect(existsSync(handInPath)).toBe(true);
      } finally {
        seeded.release?.();
      }
    },
  );

  test("a drawn try with open spending settles through its own Studio when the handed-in Studio is wired", async () => {
    const cli = realStudiosSkeleton("hand-in");
    await setTestSpendingCap(cli.stateRoot, "5.00");
    const { runFolder } = await seedDrawnTry(cli.stateRoot, "run-open-spend", {
      folderState: "done",
      openSpending: true,
    });
    const looked = await cli.run(["meme", "look", "run-open-spend"]);
    expect(looked.data, looked.message).toMatchObject({ state: "not-saved" });

    const planned = await planRemove(cli, "run-open-spend");
    const removed = await cli.run(planned.yes);
    expect(removed.causeCode, removed.message).toBe("SUCCESS_COMPLETED");
    expect(existsSync(runFolder)).toBe(false);

    const cat = new Catalogue(join(cli.stateRoot, "catalogue"));
    const key = RunKey.parse("run-open-spend");
    if (!key.ok) throw new Error(key.cause);
    expect(cat.run(key.value)).toMatchObject({
      kind: "found",
      value: { kind: "left", spending: { ending: "done" } },
    });
  });

  test("meme make --give-up works across Settings", async () => {
    const cli = realStudiosSkeleton("hand-in");
    await seedDrawnTry(cli.stateRoot, "run-giveup-1", { folderState: "done" });
    const gaveUp = await cli.run([
      "meme",
      "make",
      "--run",
      "run-giveup-1",
      "--give-up",
    ]);
    expect(gaveUp.causeCode, gaveUp.message).toBe("SUCCESS_UNCHANGED");

    const cliOpenAi = realStudiosSkeleton("openai");
    await seedHandedInTry(cliOpenAi.stateRoot, "run-giveup-2");
    const gaveUp2 = await cliOpenAi.run([
      "meme",
      "make",
      "--run",
      "run-giveup-2",
      "--give-up",
    ]);
    expect(gaveUp2.causeCode, gaveUp2.message).toBe("SUCCESS_UNCHANGED");
  });
});

test("recordedImageStudiosFor uses real HandedInImageStudio and PictureProgramStudio", () => {
  const cli = realStudiosSkeleton("hand-in");
  const studios = recordedImageStudiosFor(cli.stateRoot);
  expect(studios).toHaveLength(2);
  expect(studios[0]?.capabilities.kind).toBe("hand-in");
  expect(studios[1]).toBeInstanceOf(PictureProgramStudio);
  expect(studios[1]?.capabilities.kind).toBe("draw");
});
