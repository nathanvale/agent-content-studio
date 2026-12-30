import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { FakeImageStudio } from "./support/fakes/image-studio.ts";
import {
  collectAllFiles,
  completeHandInRun,
  fieldIn,
  handInFlags,
  madeUpConcept,
  makeHandInStudio,
  planMeme,
  promoteMeme,
  samplePng,
  setTestSpendingCap,
  stringListIn,
  textIn,
  textWith,
  writeConcept,
} from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";

function snapshotFiles(
  root: string,
  skipped?: string,
): ReadonlyMap<string, Uint8Array> {
  return new Map(
    collectAllFiles(root)
      .filter((full) => skipped === undefined || !full.includes(skipped))
      .map((full) => [full, new Uint8Array(readFileSync(full))]),
  );
}

function assertSnapshotUnchanged(
  before: ReadonlyMap<string, Uint8Array>,
): void {
  for (const [path, bytes] of before) {
    expect(existsSync(path), `${path} still exists`).toBe(true);
    expect<Uint8Array>(
      new Uint8Array(readFileSync(path)),
      `${path} bytes unchanged`,
    ).toEqual(bytes);
  }
}

function assertCatalogueUnchanged(
  root: string,
  before: ReadonlyMap<string, Uint8Array>,
): void {
  expect([...snapshotFiles(root).keys()].toSorted()).toEqual(
    [...before.keys()].toSorted(),
  );
  assertSnapshotUnchanged(before);
}

describe("P1, P6, P8: numbered tries keep earlier files intact, preserve askedBy, and approve one exact try", () => {
  test("drawing Studio asks once per try under its own key, leaves try 1 unchanged, keeps askedBy, and approves try 2", async () => {
    const studio = skeleton();
    await setTestSpendingCap(studio.stateRoot);
    const firstPlan = await planMeme(studio, madeUpConcept);
    const firstMade = await studio.run([
      ...firstPlan.yes,
      "--asked-by",
      "sam-example",
    ]);
    expect(firstMade.causeCode).toBe("SUCCESS_COMPLETED");
    expect(firstMade.data).toMatchObject({
      run: firstPlan.run,
      meme: firstPlan.run,
      number: 1,
      askedBy: "sam-example",
    });

    const cataloguePath = join(studio.stateRoot, "catalogue");
    const afterTry1 = snapshotFiles(cataloguePath, "/spending/");

    const try2Concept = { ...madeUpConcept, caption: "Fixed caption two" };
    const try2Plan = await planMeme(studio, try2Concept, [
      "--try-again",
      firstPlan.run,
    ]);
    expect(try2Plan.run).toBe(`${firstPlan.run}-try-2`);
    expect(fieldIn(try2Plan.plan.data, "tryAgain")).toEqual({
      meme: firstPlan.run,
      number: 2,
      from: firstPlan.run,
    });
    expect(try2Plan.plan.message).toContain("try 2");
    expect(try2Plan.plan.message).toContain("Earlier tries stay as they are");
    expect(try2Plan.plan.message).not.toContain("changing the words");
    expect(try2Plan.yes).toContain("--asked-by");
    expect(try2Plan.yes).toContain("sam-example");
    assertSnapshotUnchanged(afterTry1);

    const try2Made = await studio.run(try2Plan.yes);
    expect(try2Made.causeCode).toBe("SUCCESS_COMPLETED");
    expect(try2Made.message).toContain("try 2");
    expect(try2Made.data).toMatchObject({
      run: `${firstPlan.run}-try-2`,
      meme: firstPlan.run,
      number: 2,
      askedBy: "sam-example",
    });
    assertSnapshotUnchanged(afterTry1);

    const afterTry2 = snapshotFiles(cataloguePath, "/spending/");
    const try3Concept = { ...madeUpConcept, caption: "Fixed caption three" };
    const try3Plan = await planMeme(studio, try3Concept, [
      "--try-again",
      try2Plan.run,
    ]);
    expect(try3Plan.run).toBe(`${firstPlan.run}-try-3`);
    expect(try3Plan.plan.message).not.toContain("changing the words");
    expect(fieldIn(try3Plan.plan.data, "tryAgain")).toEqual({
      meme: firstPlan.run,
      number: 3,
      from: try2Plan.run,
    });
    const try3Yes = try3Plan.yes.filter(
      (part, index, list) =>
        part !== "--asked-by" && list[index - 1] !== "--asked-by",
    );
    const try3Made = await studio.run([
      ...try3Yes,
      "--asked-by",
      "alex-example",
    ]);
    expect(try3Made.causeCode).toBe("SUCCESS_COMPLETED");
    expect(try3Made.data).toMatchObject({
      run: `${firstPlan.run}-try-3`,
      meme: firstPlan.run,
      number: 3,
      askedBy: "alex-example",
    });
    assertSnapshotUnchanged(afterTry2);

    const try4Plan = await planMeme(
      studio,
      { ...madeUpConcept, caption: "Fixed caption four" },
      ["--try-again", firstPlan.run],
    );
    expect(try4Plan.plan.causeCode).toBe("SUCCESS_UNCHANGED");
    expect(try4Plan.run).toBe(`${firstPlan.run}-try-4`);
    expect(try4Plan.plan.message).toContain("changing the words");

    expect(studio.fakes.imageStudio.sent.map((item) => item.run.text)).toEqual([
      firstPlan.run,
      try2Plan.run,
      try3Plan.run,
    ]);

    const try2PreviewBytes = readFileSync(textIn(try2Made.data, "image"));
    const promoted = await promoteMeme(studio, `art-${try2Plan.run}`);
    expect(promoted.causeCode).toBe("SUCCESS_COMPLETED");
    expect(promoted.data).toMatchObject({
      artifact: `art-${try2Plan.run}`,
      stage: "final",
    });
    const looked = await studio.run(["meme", "look", try2Plan.run]);
    expect(looked.causeCode).toBe("SUCCESS_UNCHANGED");
    expect(readFileSync(textIn(looked.data, "image"))).toEqual(
      try2PreviewBytes,
    );
    expect(fieldIn(looked.data, "meme")).toBe(firstPlan.run);
    expect(fieldIn(looked.data, "number")).toBe(2);
    expect(fieldIn(looked.data, "tries")).toEqual([
      {
        number: 1,
        run: firstPlan.run,
        saved: "preview",
        image: textIn(firstMade.data, "image"),
      },
      {
        number: 2,
        run: try2Plan.run,
        saved: "final",
        image: textIn(looked.data, "image"),
      },
      {
        number: 3,
        run: try3Plan.run,
        saved: "preview",
        image: textIn(try3Made.data, "image"),
      },
    ]);
  });

  test("try 1 can be approved while try 2 still waits, and try 2 finishes after that", async () => {
    const studio = makeHandInStudio();
    const p1 = await planMeme(studio, madeUpConcept, [...handInFlags]);
    await completeHandInRun(studio, p1.yes, textIn(p1.plan.data, "path"), 11);

    const p2 = await planMeme(
      studio,
      { ...madeUpConcept, caption: "Waiting try two" },
      ["--try-again", p1.run, ...handInFlags],
    );
    expect(await studio.run(p2.yes)).toMatchObject({
      causeCode: "DOMAIN_IMAGE_WAITING",
    });

    expect(await promoteMeme(studio, `art-${p1.run}`)).toMatchObject({
      causeCode: "SUCCESS_COMPLETED",
      data: { artifact: `art-${p1.run}`, stage: "final" },
    });

    const try1FinalBytes = readFileSync(
      join(
        studio.stateRoot,
        "catalogue",
        "artifacts",
        `art-${p1.run}.final.png`,
      ),
    );
    writeFileSync(textIn(p2.plan.data, "path"), samplePng(22));
    const done2 = await studio.run(p2.yes);
    expect(done2.causeCode, done2.message).toBe("SUCCESS_COMPLETED");
    expect(
      readFileSync(
        join(
          studio.stateRoot,
          "catalogue",
          "artifacts",
          `art-${p1.run}.final.png`,
        ),
      ),
    ).toEqual(try1FinalBytes);
  });
});

describe("P2: one number belongs to one request", () => {
  test("two plans for the same try number: first yes wins, second is refused with --try-again repair and leaves files unchanged", async () => {
    const studio = skeleton({
      imageStudio: new FakeImageStudio({ kind: "not-sent" }),
    });
    await setTestSpendingCap(studio.stateRoot);
    const p1 = await planMeme(studio, madeUpConcept);
    await studio.run(p1.yes);

    const conceptA = join(studio.home, "a.json");
    const conceptB = join(studio.home, "b.json");
    writeFileSync(
      conceptA,
      JSON.stringify({ ...madeUpConcept, caption: "Caption A" }),
    );
    writeFileSync(
      conceptB,
      JSON.stringify({ ...madeUpConcept, caption: "Caption B" }),
    );

    const planA = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      conceptA,
      "--try-again",
      p1.run,
    ]);
    const planB = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      conceptB,
      "--try-again",
      p1.run,
    ]);
    expect(textIn(planA.data, "run")).toBe(`${p1.run}-try-2`);
    expect(textIn(planB.data, "run")).toBe(`${p1.run}-try-2`);

    const yesA = stringListIn(planA.data, "yesCommand");
    const yesB = stringListIn(planB.data, "yesCommand");
    await studio.run(yesA);
    const catalogueRoot = join(studio.stateRoot, "catalogue");
    const snapshot = snapshotFiles(catalogueRoot);

    const second = await studio.run(yesB);
    expect(second).toMatchObject({
      causeCode: "DOMAIN_RUN_USED",
      transactionState: "unchanged",
      message: textWith("--try-again"),
    });
    assertCatalogueUnchanged(catalogueRoot, snapshot);
  });
});

describe("P3 and P7: numbering and meme look count unreadable records and orphan pictures, sort numerically, and refuse unlisted folders", () => {
  test("next number skips damaged records and orphan pictures without filling gaps, and meme look lists 10 after 9 and marks damaged tries unreadable", async () => {
    const studio = makeHandInStudio();
    const p1 = await planMeme(studio, madeUpConcept, [...handInFlags]);
    const made1 = await completeHandInRun(
      studio,
      p1.yes,
      textIn(p1.plan.data, "path"),
      1,
    );

    const runsDir = join(studio.stateRoot, "catalogue", "runs");
    const artifactsDir = join(studio.stateRoot, "catalogue", "artifacts");
    writeFileSync(join(runsDir, `${p1.run}-try-2.json`), "{ damaged");
    writeFileSync(
      join(artifactsDir, `art-${p1.run}-try-9.preview.png`),
      samplePng(9),
    );

    const nextPlan = await planMeme(
      studio,
      { ...madeUpConcept, caption: "Try ten" },
      ["--try-again", p1.run, ...handInFlags],
    );
    expect(nextPlan.run).toBe(`${p1.run}-try-10`);
    expect((await studio.run(nextPlan.yes)).causeCode).toBe(
      "DOMAIN_IMAGE_WAITING",
    );
    const made10 = await completeHandInRun(
      studio,
      nextPlan.yes,
      textIn(nextPlan.plan.data, "path"),
      10,
    );

    const callsBeforeLook = [...studio.fakes.imageStudio.calls];
    const looked = await studio.run(["meme", "look", p1.run]);
    expect(looked.causeCode).toBe("SUCCESS_UNCHANGED");
    expect(studio.fakes.imageStudio.calls).toEqual(callsBeforeLook);
    expect(fieldIn(looked.data, "tries")).toEqual([
      {
        number: 1,
        run: p1.run,
        saved: "preview",
        image: textIn(made1.data, "image"),
      },
      { number: 2, run: `${p1.run}-try-2`, saved: "unreadable", image: null },
      { number: 9, run: `${p1.run}-try-9`, saved: "unreadable", image: null },
      {
        number: 10,
        run: `${p1.run}-try-10`,
        saved: "preview",
        image: textIn(made10.data, "image"),
      },
    ]);
  });

  test("unreadable runs/ or artifacts/ folder refuses both --try-again and meme look with DOMAIN_STATE_UNREADABLE", async () => {
    const studio = skeleton();
    await setTestSpendingCap(studio.stateRoot);
    const p1 = await planMeme(studio, madeUpConcept);
    await studio.run(p1.yes);
    const artifactsDir = join(studio.stateRoot, "catalogue", "artifacts");
    const runsDir = join(studio.stateRoot, "catalogue", "runs");
    chmodSync(artifactsDir, 0o100);
    try {
      const conceptPath = writeConcept(studio, {
        ...madeUpConcept,
        caption: "Blocked list",
      });
      const planRefused = await studio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        conceptPath,
        "--try-again",
        p1.run,
      ]);
      expect(planRefused.causeCode).toBe("DOMAIN_STATE_UNREADABLE");
      const lookRefused = await studio.run(["meme", "look", p1.run]);
      expect(lookRefused.causeCode).toBe("DOMAIN_STATE_UNREADABLE");
    } finally {
      chmodSync(artifactsDir, 0o700);
      chmodSync(runsDir, 0o700);
    }
  });

  test("F4: meme look reports none when a Run record exists without an Artifact record and only a reference image is in artifacts/, and unreadable when preview or final png is present", async () => {
    const studio = makeHandInStudio();
    const p1 = await planMeme(studio, madeUpConcept, [...handInFlags]);
    await completeHandInRun(studio, p1.yes, textIn(p1.plan.data, "path"), 71);

    const p2 = await planMeme(
      studio,
      { ...madeUpConcept, caption: "Ref only" },
      ["--try-again", p1.run, ...handInFlags],
    );
    expect((await studio.run(p2.yes)).causeCode).toBe("DOMAIN_IMAGE_WAITING");

    const p3 = await planMeme(
      studio,
      { ...madeUpConcept, caption: "Preview png only" },
      ["--try-again", p1.run, ...handInFlags],
    );
    expect((await studio.run(p3.yes)).causeCode).toBe("DOMAIN_IMAGE_WAITING");

    const artifactsDir = join(studio.stateRoot, "catalogue", "artifacts");
    writeFileSync(
      join(artifactsDir, `art-${p2.run}.reference.1.png`),
      samplePng(72),
    );
    writeFileSync(
      join(artifactsDir, `art-${p3.run}.preview.png`),
      samplePng(73),
    );

    const looked = await studio.run(["meme", "look", p1.run]);
    expect(looked.causeCode).toBe("SUCCESS_UNCHANGED");
    expect(fieldIn(looked.data, "tries")).toEqual([
      {
        number: 1,
        run: p1.run,
        saved: "preview",
        image: join(artifactsDir, `art-${p1.run}.preview.png`),
      },
      {
        number: 2,
        run: p2.run,
        saved: "none",
        image: null,
      },
      {
        number: 3,
        run: p3.run,
        saved: "unreadable",
        image: null,
      },
    ]);
  });

  test("F6: numbering counts a recorded try with no artifact file, and meme look marks a try unreadable when its picture file is missing or altered", async () => {
    const handIn = makeHandInStudio();
    const h1 = await planMeme(handIn, madeUpConcept, [...handInFlags]);
    await completeHandInRun(handIn, h1.yes, textIn(h1.plan.data, "path"), 81);
    const h2 = await planMeme(
      handIn,
      { ...madeUpConcept, caption: "Waiting in runs only" },
      ["--try-again", h1.run, ...handInFlags],
    );
    expect((await handIn.run(h2.yes)).causeCode).toBe("DOMAIN_IMAGE_WAITING");
    const h3 = await planMeme(
      handIn,
      { ...madeUpConcept, caption: "Next after runs-only try 2" },
      ["--try-again", h1.run, ...handInFlags],
    );
    expect(h3.run).toBe(`${h1.run}-try-3`);

    const studio = skeleton();
    await setTestSpendingCap(studio.stateRoot);
    const p1 = await planMeme(studio, madeUpConcept);
    expect((await studio.run(p1.yes)).causeCode).toBe("SUCCESS_COMPLETED");
    for (const caption of ["Missing png", "Altered png"]) {
      const p = await planMeme(studio, { ...madeUpConcept, caption }, [
        "--try-again",
        p1.run,
      ]);
      expect((await studio.run(p.yes)).causeCode).toBe("SUCCESS_COMPLETED");
    }
    const p2 = { run: `${p1.run}-try-2` };
    const p3 = { run: `${p1.run}-try-3` };

    const artifactsDir = join(studio.stateRoot, "catalogue", "artifacts");
    rmSync(join(artifactsDir, `art-${p2.run}.preview.png`));
    writeFileSync(
      join(artifactsDir, `art-${p3.run}.preview.png`),
      samplePng(84),
    );

    const looked = await studio.run(["meme", "look", p1.run]);
    expect(looked.causeCode).toBe("SUCCESS_UNCHANGED");
    expect(fieldIn(looked.data, "tries")).toEqual([
      {
        number: 1,
        run: p1.run,
        saved: "preview",
        image: join(artifactsDir, `art-${p1.run}.preview.png`),
      },
      {
        number: 2,
        run: p2.run,
        saved: "unreadable",
        image: null,
      },
      {
        number: 3,
        run: p3.run,
        saved: "unreadable",
        image: null,
      },
    ]);
  });
});
