import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { RunKey } from "../src/artifact/rules.ts";
import { Catalogue } from "../src/catalogue/catalogue.ts";
import { runBlock } from "../src/commands/meme-run.ts";
import { planSha256Of, requestFor } from "../src/concept/rules.ts";
import { HandedInImageStudio } from "../src/handed-in/image-studio.ts";
import { readBytes } from "../src/shared/read-bytes.ts";
import {
  completeHandInRun,
  fieldIn,
  handInFlags,
  listIn,
  madeUpConcept,
  makeHandInStudio,
  planMeme,
  samplePng,
  setTestSpendingCap,
  textIn,
  textWith,
  writeConcept,
} from "./support/meme.ts";
import {
  FakeImageStudio,
  noClearAnswer,
} from "./support/fakes/image-studio.ts";
import { makePreview, skeleton } from "./support/skeleton.ts";

function keysOf(value: unknown): readonly string[] {
  return typeof value === "object" && value !== null ? Object.keys(value) : [];
}

describe("P4 and P5: early picture on try 2+ is refused before and inside the lock, while resumed try 2+ finishes", () => {
  test("regular file, broken symlink, and directory at try 2 hand-in path are refused with DOMAIN_IMAGE_EARLY before any Run record is created, and once recorded runBlock allows the picture", async () => {
    for (const kind of ["file", "broken-link", "folder"] as const) {
      const studio = makeHandInStudio();
      const p1 = await planMeme(studio, madeUpConcept, [...handInFlags]);
      await completeHandInRun(studio, p1.yes, textIn(p1.plan.data, "path"), 3);

      const p2Concept = { ...madeUpConcept, caption: `Early ${kind}` };
      const p2 = await planMeme(studio, p2Concept, [
        "--try-again",
        p1.run,
        ...handInFlags,
      ]);
      const earlyPath = textIn(p2.plan.data, "path");
      mkdirSync(join(studio.stateRoot, "hand-in"), { recursive: true });
      if (kind === "file") writeFileSync(earlyPath, samplePng(4));
      else if (kind === "broken-link")
        symlinkSync(join(studio.home, "missing-target.png"), earlyPath);
      else mkdirSync(earlyPath);

      const refused = await studio.run(p2.yes);
      expect(refused.causeCode, kind).toBe("DOMAIN_IMAGE_EARLY");
      expect(refused.transactionState, kind).toBe("unchanged");
      expect(refused.message, kind).toContain(earlyPath);
      expect(refused.message, kind).toContain("Move");
      expect(refused.repairAction, kind).toContain("Move");
      expect(refused.repairAction, kind).toContain("folder that can be read");
      expect(
        existsSync(
          join(studio.stateRoot, "catalogue", "runs", `${p2.run}.json`),
        ),
        kind,
      ).toBe(false);

      rmSync(earlyPath, { recursive: true, force: true });
      const waiting = await studio.run(p2.yes);
      expect(waiting.causeCode, `${kind} waiting`).toBe("DOMAIN_IMAGE_WAITING");

      writeFileSync(earlyPath, samplePng(5));
      const parsedRun = RunKey.parse(p2.run);
      if (!parsedRun.ok) throw new Error(parsedRun.cause);
      const imageStudio = {
        kind: "hand-in" as const,
        madeWith: "a drawing app",
        digitalSourceType: "digitalCreation" as const,
      };
      const request = requestFor(
        parsedRun.value,
        {
          ...p2Concept,
          why: null,
          joke: null,
          answers: null,
          items: { characters: [], props: [], places: [] },
        },
        p2Concept.scene,
        [],
      );
      const requestSha256 = planSha256Of(request, imageStudio, {
        archetypes: [{ name: "meme-image", version: 1 }],
        packs: [],
        items: [],
      });
      const blocked = await runBlock(
        new Catalogue(join(studio.stateRoot, "catalogue")),
        {
          studio: new HandedInImageStudio(
            join(studio.stateRoot, "hand-in"),
            readBytes,
          ),
          imageStudio,
          request,
          requestSha256,
          askedBy: "me",
        },
      );
      expect(blocked, `${kind} allowed after record exists`).toBeNull();
    }
  });

  function makeGapHandInStudio() {
    let handInFolder = "";
    let onAfterPreflight: (() => void) | undefined;
    let capabilitiesReads = 0;
    const studio = skeleton({
      imageStudioPort: (stateRoot) => {
        handInFolder = join(stateRoot, "hand-in");
        const inner = new HandedInImageStudio(handInFolder, readBytes);
        return {
          get capabilities() {
            if (onAfterPreflight !== undefined) {
              capabilitiesReads += 1;
              if (capabilitiesReads === 5) {
                const fire = onAfterPreflight;
                onAfterPreflight = undefined;
                fire();
              }
            }
            return inner.capabilities;
          },
          look: (run) => inner.look(run),
          draw: (request, yes, signal) => inner.draw(request, yes, signal),
          hasRunFolder: (run: RunKey) => inner.hasRunFolder(run),
          busy: () => inner.busy(),
          remove: (run) => inner.remove(run),
        };
      },
    });
    return {
      studio,
      get handInFolder() {
        return handInFolder;
      },
      armAfterPreflight(action: () => void) {
        capabilitiesReads = 0;
        onAfterPreflight = action;
      },
    };
  }

  test("an early file appearing after preflight is still caught inside the lock", async () => {
    const gap = makeGapHandInStudio();
    const { studio } = gap;
    const p1 = await planMeme(studio, madeUpConcept, [...handInFlags]);
    await completeHandInRun(studio, p1.yes, textIn(p1.plan.data, "path"), 6);

    const p2 = await planMeme(
      studio,
      { ...madeUpConcept, caption: "Late arrival" },
      ["--try-again", p1.run, ...handInFlags],
    );
    const earlyPath = textIn(p2.plan.data, "path");
    let planted = false;
    gap.armAfterPreflight(() => {
      planted = true;
      mkdirSync(gap.handInFolder, { recursive: true });
      writeFileSync(earlyPath, samplePng(7));
    });
    const refused = await studio.run(p2.yes);
    expect(planted).toBe(true);
    expect(refused.causeCode).toBe("DOMAIN_IMAGE_EARLY");
    expect(refused.transactionState).toBe("unchanged");
    expect(
      existsSync(join(studio.stateRoot, "catalogue", "runs", `${p2.run}.json`)),
    ).toBe(false);
  });

  test("a saved picture of the Run appearing after preflight is still caught inside the lock", async () => {
    const gap = makeGapHandInStudio();
    const { studio } = gap;
    const p1 = await planMeme(studio, madeUpConcept, [...handInFlags]);
    await completeHandInRun(studio, p1.yes, textIn(p1.plan.data, "path"), 6);

    const p2 = await planMeme(
      studio,
      { ...madeUpConcept, caption: "Late orphan picture" },
      ["--try-again", p1.run, ...handInFlags],
    );
    const savedPicturePath = join(
      studio.stateRoot,
      "catalogue",
      "artifacts",
      `art-${p2.run}.preview.png`,
    );
    const savedBytes = samplePng(9);
    let planted = false;
    gap.armAfterPreflight(() => {
      planted = true;
      mkdirSync(join(studio.stateRoot, "catalogue", "artifacts"), {
        recursive: true,
      });
      writeFileSync(savedPicturePath, savedBytes);
    });
    const refused = await studio.run(p2.yes);
    expect(planted).toBe(true);
    expect(refused.causeCode).toBe("DOMAIN_RUN_USED");
    expect(refused.transactionState).toBe("unchanged");
    expect(
      existsSync(join(studio.stateRoot, "catalogue", "runs", `${p2.run}.json`)),
    ).toBe(false);
    expect<Uint8Array>(new Uint8Array(readFileSync(savedPicturePath))).toEqual(
      savedBytes,
    );
  });

  test("F3/F6: unreadable hand-in path (ENOTDIR) refuses with DOMAIN_IMAGE_EARLY naming path, code, and folder repair", async () => {
    const studio = makeHandInStudio();
    const p1 = await planMeme(studio, madeUpConcept, [...handInFlags]);
    await completeHandInRun(studio, p1.yes, textIn(p1.plan.data, "path"), 8);

    const p2 = await planMeme(
      studio,
      { ...madeUpConcept, caption: "Hand-in is file" },
      ["--try-again", p1.run, ...handInFlags],
    );
    const handInDir = join(studio.stateRoot, "hand-in");
    rmSync(handInDir, { recursive: true, force: true });
    writeFileSync(handInDir, "not a folder");

    const refused = await studio.run(p2.yes);
    expect(refused.causeCode).toBe("DOMAIN_IMAGE_EARLY");
    expect(refused.transactionState).toBe("unchanged");
    expect(refused.message).toContain(textIn(p2.plan.data, "path"));
    expect(refused.message).toContain("ENOTDIR");
    expect(refused.message).toContain(handInDir);
    expect(refused.message).toContain("folder that can be read");
    expect(refused.message).not.toContain("Move that file away");
    expect(refused.repairAction).toContain("Move");
    expect(refused.repairAction).toContain("folder that can be read");
    expect(
      existsSync(join(studio.stateRoot, "catalogue", "runs", `${p2.run}.json`)),
    ).toBe(false);
  });
});

describe("edge cases, key shapes, backwards compatibility, and state report", () => {
  test("keys that only look like tries count as try 1, and a first key too long for a suffix is refused", async () => {
    const studio = skeleton();
    const runsDir = join(studio.stateRoot, "catalogue", "runs");
    mkdirSync(runsDir, { recursive: true });
    for (const lookAlike of [
      "run-a-try-0",
      "run-a-try-1",
      "run-a-try-02",
      "run-a-try-10000",
      "run-a-try-",
    ]) {
      writeFileSync(
        join(runsDir, `${lookAlike}.json`),
        JSON.stringify({
          run: lookAlike,
          requestSha256: "a".repeat(64),
          askedBy: "me",
          imageStudio: { kind: "studio", studio: "fake-image-studio" },
        }),
      );
      const looked = await studio.run(["meme", "look", lookAlike]);
      expect(looked.causeCode, lookAlike).toBe("SUCCESS_UNCHANGED");
      expect(fieldIn(looked.data, "meme"), lookAlike).toBe(lookAlike);
      expect(fieldIn(looked.data, "number"), lookAlike).toBe(1);
    }

    const longFirst = `run-${"x".repeat(56)}`;
    expect(longFirst.length).toBe(60);
    writeFileSync(
      join(runsDir, `${longFirst}.json`),
      JSON.stringify({
        run: longFirst,
        requestSha256: "b".repeat(64),
        askedBy: "me",
        imageStudio: { kind: "studio", studio: "fake-image-studio" },
      }),
    );
    const conceptPath = writeConcept(studio, {
      ...madeUpConcept,
      caption: "Too long",
    });
    const refused = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      conceptPath,
      "--try-again",
      longFirst,
    ]);
    expect(refused.causeCode).toBe("DOMAIN_RUN_KEY_INVALID");
    expect(refused.message).toContain("64");
  });

  test("--try-again refuses missing Run, damaged record, linked record, audio Run, and two Concepts", async () => {
    const studio = skeleton();
    const concept1 = writeConcept(studio, madeUpConcept);
    const concept2 = join(studio.home, "c2.json");
    writeFileSync(
      concept2,
      JSON.stringify({ ...madeUpConcept, caption: "Second concept" }),
    );

    await setTestSpendingCap(studio.stateRoot);
    const p1 = await planMeme(studio, madeUpConcept);
    await studio.run(p1.yes);

    expect(
      await studio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        concept1,
        "--try-again",
        "run-missing-1",
      ]),
    ).toMatchObject({ causeCode: "DOMAIN_RUN_UNKNOWN" });

    expect(
      await studio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        concept1,
        "--concept",
        concept2,
        "--try-again",
        p1.run,
      ]),
    ).toMatchObject({
      causeCode: "DOMAIN_CONCEPT_UNREADABLE",
      message: textWith("--try-again"),
    });

    await makePreview(studio, "run-audio-only");
    expect(
      await studio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        concept1,
        "--try-again",
        "run-audio-only",
      ]),
    ).toMatchObject({ causeCode: "DOMAIN_RUN_UNKNOWN" });

    const runsDir = join(studio.stateRoot, "catalogue", "runs");
    writeFileSync(join(runsDir, "run-damaged-1.json"), "{ not json");
    expect(
      await studio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        concept1,
        "--try-again",
        "run-damaged-1",
      ]),
    ).toMatchObject({ causeCode: "DOMAIN_STATE_UNREADABLE" });

    const realFile = join(studio.home, "external-run.json");
    writeFileSync(
      realFile,
      JSON.stringify({
        run: "run-linked-1",
        requestSha256: "c".repeat(64),
        askedBy: "me",
        imageStudio: { kind: "studio", studio: "fake-image-studio" },
      }),
    );
    symlinkSync(realFile, join(runsDir, "run-linked-1.json"));
    expect(
      await studio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        concept1,
        "--try-again",
        "run-linked-1",
      ]),
    ).toMatchObject({ causeCode: "DOMAIN_STATE_UNREADABLE" });
  });

  test("a Run record written by adef3f1 is try 1 and can be tried again, and Plan without --try-again keeps adef3f1 shape", async () => {
    const studio = skeleton();
    const runsDir = join(studio.stateRoot, "catalogue", "runs");
    mkdirSync(runsDir, { recursive: true });
    writeFileSync(
      join(runsDir, "run-adef3f1-legacy.json"),
      JSON.stringify(
        {
          run: "run-adef3f1-legacy",
          requestSha256: "d".repeat(64),
          askedBy: "sam-example",
          imageStudio: { kind: "studio", studio: "fake-image-studio" },
        },
        null,
        2,
      ),
    );
    const looked = await studio.run(["meme", "look", "run-adef3f1-legacy"]);
    expect(looked.causeCode).toBe("SUCCESS_UNCHANGED");
    expect(fieldIn(looked.data, "meme")).toBe("run-adef3f1-legacy");
    expect(fieldIn(looked.data, "number")).toBe(1);
    expect(fieldIn(looked.data, "tries")).toEqual([
      {
        number: 1,
        run: "run-adef3f1-legacy",
        saved: "none",
        image: null,
      },
    ]);

    const retried = await planMeme(
      studio,
      { ...madeUpConcept, caption: "Legacy retry" },
      ["--try-again", "run-adef3f1-legacy"],
    );
    expect(retried.run).toBe("run-adef3f1-legacy-try-2");
    expect(retried.yes).toContain("sam-example");

    await setTestSpendingCap(studio.stateRoot);
    const plain = await planMeme(studio, madeUpConcept);
    expect(fieldIn(plain.plan.data, "tryAgain")).toBeUndefined();
    expect(keysOf(plain.plan.data)).toEqual([
      "run",
      "caption",
      "scene",
      "finishedPrompt",
      "size",
      "quality",
      "archetypes",
      "packs",
      "style",
      "items",
      "references",
      "joke",
      "why",
      "fingerprint",
      "yesCommand",
      "request",
      "cost",
      "offLimits",
      "spending",
    ]);
    expect(plain.plan.message).toBe(
      `Plan: Run ${plain.run} asks fake-image-studio for one medium 1024x1536 picture. Estimated cost: 7 US cents; the real cost is known once it is drawn. No style was picked. Available Archetypes: beach-ink, beach-paper. No Lens was picked, so the joke was not checked. No off-limits list is set, so nothing was checked against one. Nothing is sent until you say yes with meme make.`,
    );
  });

  test("state report lists each unfinished try by itself", async () => {
    const studio = skeleton({
      imageStudio: new FakeImageStudio(noClearAnswer),
    });
    await setTestSpendingCap(studio.stateRoot);
    const p1 = await planMeme(studio);
    await studio.run(p1.yes);
    const p2 = await planMeme(
      studio,
      { ...madeUpConcept, caption: "Second unfinished try" },
      ["--try-again", p1.run],
    );
    await studio.run(p2.yes);
    const report = await studio.run(["state", "report"]);
    expect(report.causeCode).toBe("SUCCESS_UNCHANGED");
    const unfinished = listIn(report.data, "unfinished");
    const runs = unfinished
      .map((entry) => {
        const facts = fieldIn(entry, "facts");
        return typeof facts === "object" && facts !== null
          ? String(fieldIn(facts, "run"))
          : "";
      })
      .toSorted();
    expect(runs).toEqual([p1.run, p2.run].toSorted());
  });
});
