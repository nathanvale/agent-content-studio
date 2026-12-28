import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { RunKey } from "../src/artifact/rules.ts";
import { planSha256Of, requestFor } from "../src/concept/rules.ts";
import { HandedInImageStudio } from "../src/handed-in/image-studio.ts";
import { readBytes } from "../src/shared/read-bytes.ts";
import { FakeImageStudio } from "./support/fakes/image-studio.ts";
import {
  madeUpConcept,
  planMeme,
  planPromoteMeme,
  textIn,
  textWith,
  writeConcept,
} from "./support/meme.ts";
import { createPictureBytes } from "./support/picture-bytes.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

describe("a handed-in Run is never sent to a drawing image Studio", () => {
  test("a handed-in Run recorded in user state is refused by a wired drawing Adapter before the fake is ever called", async () => {
    const handIn = skeleton({
      imageStudioPort: (stateRoot) =>
        new HandedInImageStudio(join(stateRoot, "hand-in"), readBytes),
    });
    const { run, yes } = await planMeme(handIn, madeUpConcept, [
      "--made-with",
      "a drawing app",
      "--source-type",
      "digitalCreation",
    ]);
    expect(await handIn.run(yes)).toMatchObject({
      causeCode: "DOMAIN_IMAGE_WAITING",
    });

    const fake = new FakeImageStudio();
    const drawing = skeleton({
      imageStudio: fake,
      stateFolder: handIn.stateRoot,
    });
    const conceptPath = writeConcept(drawing);
    const parsedRun = RunKey.parse(run);
    if (!parsedRun.ok) throw new Error(parsedRun.cause);
    const drawFingerprint = planSha256Of(
      requestFor(
        parsedRun.value,
        {
          ...madeUpConcept,
          why: null,
          joke: null,
          answers: null,
          items: { characters: [], props: [], places: [] },
        },
        madeUpConcept.scene,
        [],
      ),
      { kind: "studio", studio: fake.capabilities.studio },
      {
        archetypes: [{ name: "meme-image", version: 1 }],
        packs: [],
        items: [],
      },
    );
    expect(
      await drawing.run([
        "meme",
        "make",
        "--concept",
        conceptPath,
        "--run",
        run,
        "--yes",
        drawFingerprint,
      ]),
    ).toMatchObject({
      causeCode: "DOMAIN_RUN_USED",
      message: textWith(
        "This command sent nothing to an image Studio and spent nothing",
      ),
    });
    expect(await drawing.run(["meme", "look", run])).toMatchObject({
      causeCode: "DOMAIN_RUN_USED",
    });
    expect(fake.calls).toEqual([]);
    expect(fake.sent).toEqual([]);
  });
});

describe("hand-in flags are strictly checked", () => {
  test.each([
    ["missing both flags", []],
    ["missing --source-type", ["--made-with", "a drawing app"]],
    ["missing --made-with", ["--source-type", "digitalCreation"]],
    [
      "blank --made-with",
      ["--made-with", "   ", "--source-type", "digitalCreation"],
    ],
    [
      "newline in --made-with",
      ["--made-with", "line one\nline two", "--source-type", "digitalCreation"],
    ],
    [
      "control char in --made-with",
      ["--made-with", "app\tname", "--source-type", "digitalCreation"],
    ],
  ])("refuses %s before writing anything", async (_, flags) => {
    const studio = skeleton({
      imageStudioPort: (stateRoot) =>
        new HandedInImageStudio(join(stateRoot, "hand-in"), readBytes),
    });
    const path = writeConcept(studio);
    const result = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      path,
      ...flags,
    ]);
    expect(result.causeCode).toBe("DOMAIN_HAND_IN_INVALID");
    expect(existsSync(studio.stateRoot)).toBe(false);
  });

  test("refuses --made-with over 80 characters and unknown --source-type at usage validation", async () => {
    const studio = skeleton({
      imageStudioPort: (stateRoot) =>
        new HandedInImageStudio(join(stateRoot, "hand-in"), readBytes),
    });
    const path = writeConcept(studio);
    expect(
      await studio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        path,
        "--made-with",
        "a".repeat(81),
        "--source-type",
        "digitalCreation",
      ]),
    ).toMatchObject({ causeCode: "USAGE_INVALID_INVOCATION" });
    expect(
      await studio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        path,
        "--made-with",
        "a drawing app",
        "--source-type",
        "notAnIptcCode",
      ]),
    ).toMatchObject({ causeCode: "USAGE_INVALID_INVOCATION" });
  });

  test("refuses handed-in Run record with unknown field or invalid madeWith", async () => {
    const studio = skeleton({
      imageStudioPort: (stateRoot) =>
        new HandedInImageStudio(join(stateRoot, "hand-in"), readBytes),
    });
    const { run, yes } = await planMeme(studio, madeUpConcept, [
      "--made-with",
      "a drawing app",
      "--source-type",
      "digitalCreation",
    ]);
    await studio.run(yes);
    const runPath = join(studio.stateRoot, "catalogue", "runs", `${run}.json`);
    writeFileSync(
      runPath,
      JSON.stringify({
        run,
        requestSha256: "0".repeat(64),
        askedBy: "me",
        imageStudio: {
          kind: "hand-in",
          madeWith: "a drawing app",
          digitalSourceType: "digitalCreation",
          studio: "forbidden",
        },
      }),
    );
    expect(await studio.run(["meme", "look", run])).toMatchObject({
      causeCode: "DOMAIN_STATE_UNREADABLE",
    });
    writeFileSync(
      runPath,
      JSON.stringify({
        run,
        requestSha256: "0".repeat(64),
        askedBy: "me",
        imageStudio: {
          kind: "hand-in",
          madeWith: "line one\nline two",
          digitalSourceType: "digitalCreation",
        },
      }),
    );
    expect(await studio.run(["meme", "look", run])).toMatchObject({
      causeCode: "DOMAIN_STATE_UNREADABLE",
    });
  });

  test("refuses a changed --made-with or --source-type after meme make plan", async () => {
    const studio = skeleton({
      imageStudioPort: (stateRoot) =>
        new HandedInImageStudio(join(stateRoot, "hand-in"), readBytes),
    });
    const { yes } = await planMeme(studio, madeUpConcept, [
      "--made-with",
      "a drawing app",
      "--source-type",
      "digitalCreation",
    ]);
    const changedMadeWith = yes.map((arg) =>
      arg === "a drawing app" ? "another drawing app" : arg,
    );
    expect(await studio.run(changedMadeWith)).toMatchObject({
      causeCode: "DOMAIN_YES_MISMATCH",
      transactionState: "unchanged",
    });
    expect(existsSync(studio.stateRoot)).toBe(false);

    const changedSourceType = yes.map((arg) =>
      arg === "digitalCreation" ? "trainedAlgorithmicMedia" : arg,
    );
    expect(await studio.run(changedSourceType)).toMatchObject({
      causeCode: "DOMAIN_YES_MISMATCH",
      transactionState: "unchanged",
    });
    expect(existsSync(studio.stateRoot)).toBe(false);
  });

  test("an existing handed-in PNG is cleaned, saved, looked up and promoted in-process, and unrelated files in hand-in are ignored", async () => {
    const studio = skeleton({
      imageStudioPort: (stateRoot) =>
        new HandedInImageStudio(join(stateRoot, "hand-in"), readBytes),
    });
    const { plan, run, yes } = await planMeme(studio, madeUpConcept, [
      "--made-with",
      "a drawing app",
      "--source-type",
      "digitalCreation",
    ]);
    const expectedPath = textIn(plan.data, "path");
    expect(existsSync(studio.stateRoot)).toBe(false);
    expect(plan.message).toBe(
      `Plan: Run ${run} takes a handed-in ${madeUpConcept.size} picture at ${expectedPath} (made with a drawing app, source type digitalCreation). Nothing will be sent and there is no cost. No style was picked. Available Archetypes: beach-ink, beach-paper. No Lens was picked, so the joke was not checked. No off-limits list is set, so nothing was checked against one. If the folder is not there yet, run the yesCommand once to create it; then save the PNG at ${expectedPath} and run the yesCommand again.`,
    );
    const folder = join(studio.stateRoot, "hand-in");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "unrelated.png"), "ignored");
    const port = new HandedInImageStudio(folder, readBytes);
    const parsedRun = RunKey.parse(run);
    if (!parsedRun.ok) throw new Error(parsedRun.cause);
    expect(await port.look(parsedRun.value)).toMatchObject({
      kind: "waiting",
      message: `No handed-in picture for Run ${run} at ${expectedPath}. Other files in ${folder} were not used, because this Run reads only ${run}.png`,
    });
    writeFileSync(
      expectedPath,
      createPictureBytes({
        width: 3,
        height: 3,
        colorType: 6,
        bitDepth: 8,
        interlace: 0,
      }),
    );
    expect(await studio.run(yes)).toMatchObject({
      causeCode: "SUCCESS_COMPLETED",
    });
    expect(await studio.run(["meme", "look", run])).toMatchObject({
      causeCode: "SUCCESS_UNCHANGED",
      data: { state: "done", stage: "preview", cost: null },
    });
    const promote = await planPromoteMeme(studio, `art-${run}`);
    expect(await studio.run(promote.yes)).toMatchObject({
      causeCode: "SUCCESS_COMPLETED",
    });
  });
});

describe("HandedInImageStudio handles unreadable or blocked hand-in folders", () => {
  test("returns waiting when the picture is missing and the hand-in folder cannot be listed (EACCES)", async () => {
    const root = testFolder("hand-in-list-");
    const folder = join(root, "hand-in");
    mkdirSync(folder, { recursive: true });
    chmodSync(folder, 0o100);
    try {
      const parsedRun = RunKey.parse("run-2026-04-01-01");
      if (!parsedRun.ok) throw new Error(parsedRun.cause);
      const port = new HandedInImageStudio(folder, () => ({
        kind: "missing",
      }));
      const expectedPath = join(folder, `${parsedRun.value.text}.png`);
      expect(await port.look(parsedRun.value)).toEqual({
        kind: "waiting",
        message: `Waiting for the handed-in picture for Run ${parsedRun.value.text} at ${expectedPath}`,
        repair: `Save a PNG picture at ${expectedPath}, then run the same meme make command again.`,
      });
    } finally {
      chmodSync(folder, 0o700);
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("returns waiting with cause, folder path and repair when a file blocks the hand-in folder (EEXIST)", async () => {
    const root = testFolder("hand-in-file-block-");
    const folder = join(root, "hand-in");
    writeFileSync(folder, "blocking file");
    try {
      const parsedRun = RunKey.parse("run-2026-04-01-02");
      if (!parsedRun.ok) throw new Error(parsedRun.cause);
      const port = new HandedInImageStudio(folder, readBytes);
      const request = requestFor(
        parsedRun.value,
        {
          ...madeUpConcept,
          why: null,
          joke: null,
          answers: null,
          items: { characters: [], props: [], places: [] },
        },
        madeUpConcept.scene,
        [],
      );
      const emptyYes = { sha256: "0".repeat(64), planText: "{}" };
      expect(
        await port.draw(request, emptyYes, new AbortController().signal),
      ).toEqual({
        kind: "waiting",
        message: `The hand-in folder ${folder} could not be created (EEXIST)`,
        repair: `Remove or move the file blocking ${folder}, then run the same meme make command again.`,
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("returns waiting with cause, folder path and repair when the parent folder is not writable (EACCES)", async () => {
    const root = testFolder("hand-in-parent-locked-");
    const parent = join(root, "locked");
    const folder = join(parent, "hand-in");
    mkdirSync(parent, { recursive: true });
    chmodSync(parent, 0o500);
    try {
      const parsedRun = RunKey.parse("run-2026-04-01-03");
      if (!parsedRun.ok) throw new Error(parsedRun.cause);
      const port = new HandedInImageStudio(folder, readBytes);
      const request = requestFor(
        parsedRun.value,
        {
          ...madeUpConcept,
          why: null,
          joke: null,
          answers: null,
          items: { characters: [], props: [], places: [] },
        },
        madeUpConcept.scene,
        [],
      );
      const emptyYes = { sha256: "0".repeat(64), planText: "{}" };
      expect(
        await port.draw(request, emptyYes, new AbortController().signal),
      ).toEqual({
        kind: "waiting",
        message: `The hand-in folder ${folder} could not be created (EACCES)`,
        repair: `Give your user write permission to create ${folder}, then run the same meme make command again.`,
      });
    } finally {
      chmodSync(parent, 0o700);
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("rethrows non-file-system errors from mkdirSync", () => {
    const root = testFolder("hand-in-non-fs-");
    const folder = join(root, "hand-in");
    try {
      const parsedRun = RunKey.parse("run-2026-04-01-04");
      if (!parsedRun.ok) throw new Error(parsedRun.cause);
      const request = requestFor(
        parsedRun.value,
        {
          ...madeUpConcept,
          why: null,
          joke: null,
          answers: null,
          items: { characters: [], props: [], places: [] },
        },
        madeUpConcept.scene,
        [],
      );
      const plainErrorPort = new HandedInImageStudio(folder, readBytes, () => {
        throw new Error("unexpected bug");
      });
      const emptyYes = { sha256: "0".repeat(64), planText: "{}" };
      expect(() =>
        plainErrorPort.draw(request, emptyYes, new AbortController().signal),
      ).toThrow("unexpected bug");

      const nodeCodeError = new (class extends Error {
        readonly code = "ERR_INVALID_ARG_VALUE";
      })("bad arg");
      const nodeCodePort = new HandedInImageStudio(folder, readBytes, () => {
        throw nodeCodeError;
      });
      expect(() =>
        nodeCodePort.draw(request, emptyYes, new AbortController().signal),
      ).toThrow("bad arg");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
