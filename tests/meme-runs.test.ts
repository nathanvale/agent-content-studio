import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { HandedInImageStudio } from "../src/handed-in/image-studio.ts";
import { readBytes } from "../src/shared/read-bytes.ts";
import { FakeImageStudio } from "./support/fakes/image-studio.ts";
import {
  madeUpConcept,
  planMeme,
  promoteMeme,
  textIn,
  textWith,
  writeConcept,
} from "./support/meme.ts";
import { createPictureBytes } from "./support/picture-bytes.ts";
import { skeleton } from "./support/skeleton.ts";

const handInFlags = [
  "--made-with",
  "a drawing app",
  "--source-type",
  "digitalCreation",
] as const;

function fieldIn(value: unknown, key: string): unknown {
  return Reflect.get(Object(value), key);
}

function listIn(value: unknown, key: string): readonly unknown[] {
  const found = fieldIn(value, key);
  if (!Array.isArray(found)) throw new Error(`Expected array at ${key}.`);
  return found;
}

function stringListIn(value: unknown, key: string): readonly string[] {
  return listIn(value, key).map(String);
}

function makeHandInStudio() {
  return skeleton({
    imageStudioPort: (stateRoot) =>
      new HandedInImageStudio(join(stateRoot, "hand-in"), readBytes),
  });
}

function samplePng(seed: number): Uint8Array {
  return createPictureBytes({
    width: 4,
    height: 4,
    colorType: 6,
    bitDepth: 8,
    interlace: 0,
    seed,
  });
}

function snapshotFiles(root: string): ReadonlyMap<string, Uint8Array> {
  const result = new Map<string, Uint8Array>();
  if (!existsSync(root)) return result;
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const full = join(folder, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile())
        result.set(full, new Uint8Array(readFileSync(full)));
    }
  };
  walk(root);
  return result;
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

async function completeHandInTry1(
  studio: ReturnType<typeof skeleton>,
  yes: readonly string[],
  handInPath: string,
  seed: number,
) {
  mkdirSync(join(studio.stateRoot, "hand-in"), { recursive: true });
  writeFileSync(handInPath, samplePng(seed));
  const done = await studio.run(yes);
  expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
  return done;
}

describe("P1, P6, P8: numbered tries keep earlier files intact, preserve askedBy, and approve one exact try", () => {
  test("drawing Studio asks once per try under its own key, leaves try 1 unchanged, keeps askedBy, and approves try 2", async () => {
    const studio = skeleton();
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

    const afterTry1 = snapshotFiles(join(studio.stateRoot, "catalogue"));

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

    const afterTry2 = snapshotFiles(join(studio.stateRoot, "catalogue"));
    const try3Concept = { ...madeUpConcept, caption: "Fixed caption three" };
    const try3Plan = await planMeme(studio, try3Concept, [
      "--try-again",
      try2Plan.run,
    ]);
    expect(try3Plan.run).toBe(`${firstPlan.run}-try-3`);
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
    await completeHandInTry1(studio, p1.yes, textIn(p1.plan.data, "path"), 11);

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
    const snapshot = snapshotFiles(join(studio.stateRoot, "catalogue"));

    const second = await studio.run(yesB);
    expect(second).toMatchObject({
      causeCode: "DOMAIN_RUN_USED",
      transactionState: "unchanged",
      message: textWith("--try-again"),
    });
    assertSnapshotUnchanged(snapshot);
  });
});

describe("P3 and P7: numbering and meme look count unreadable records and orphan pictures, sort numerically, and refuse unlisted folders", () => {
  test("next number skips damaged records and orphan pictures without filling gaps, and meme look lists 10 after 9 and marks damaged tries unreadable", async () => {
    const studio = skeleton();
    const p1 = await planMeme(studio, madeUpConcept);
    const made1 = await studio.run(p1.yes);
    expect(made1.causeCode).toBe("SUCCESS_COMPLETED");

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
      ["--try-again", p1.run],
    );
    expect(nextPlan.run).toBe(`${p1.run}-try-10`);
    const made10 = await studio.run(nextPlan.yes);
    expect(made10.causeCode).toBe("SUCCESS_COMPLETED");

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
      {
        number: 2,
        run: `${p1.run}-try-2`,
        saved: "unreadable",
        image: null,
      },
      {
        number: 9,
        run: `${p1.run}-try-9`,
        saved: "unreadable",
        image: null,
      },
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
});
