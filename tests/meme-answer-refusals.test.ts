import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { pictureByteLimit } from "../src/handed-in/picture-bytes.ts";
import { sha256Of } from "../src/keep/rules.ts";
import { coverConcept, topperConcept } from "./support/answer-concepts.ts";
import {
  pictureFixture,
  samplePictureKinds,
} from "./support/answer-pictures.ts";
import {
  completeHandInRun,
  fieldIn,
  handInFlags,
  madeUpConcept,
  makeHandInStudio,
  planMeme,
  promoteMeme,
  samplePng,
  textIn,
  textWith,
  writeConcept,
} from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";

describe("A2, A3, A4, A10: yes covers with and original fingerprint, checked at plan and make, not after save", () => {
  test("A2 & A3: changing the original bytes or cover/topper invalidates the yes with the expected message", async () => {
    const studio = skeleton();
    const originalPath = join(studio.home, "umbrella.jpg");
    const firstBytes = pictureFixture("jpeg", 1);
    writeFileSync(originalPath, firstBytes);

    const coverPlan = await planMeme(studio, {
      ...madeUpConcept,
      why: "Same gag, cleaner line.",
      answers: { with: "cover", original: "umbrella.jpg" },
    });
    expect(fieldIn(coverPlan.plan.data, "answers")).toEqual({
      with: "cover",
      original: "umbrella.jpg",
      originalSha256: sha256Of(firstBytes),
    });
    expect(coverPlan.plan.message).toContain(
      'This is a cover of "umbrella.jpg". Keep that file where it is until the picture is saved; the tool reads only its fingerprint.',
    );

    const topperPlan = await planMeme(studio, {
      ...madeUpConcept,
      why: "Same gag, cleaner line.",
      answers: { with: "topper", original: "umbrella.jpg" },
    });
    expect(topperPlan.fingerprint).not.toBe(coverPlan.fingerprint);
    expect(topperPlan.plan.message).toContain(
      'This is a topper of "umbrella.jpg".',
    );

    writeFileSync(
      coverPlan.path,
      JSON.stringify({
        ...madeUpConcept,
        why: "Same gag, cleaner line.",
        answers: { with: "topper", original: "umbrella.jpg" },
      }),
    );
    const swappedKind = await studio.run(coverPlan.yes);
    expect(swappedKind).toMatchObject({
      causeCode: "DOMAIN_YES_MISMATCH",
      message: textWith("the original it answers"),
    });

    writeFileSync(
      coverPlan.path,
      JSON.stringify({
        ...madeUpConcept,
        why: "Same gag, cleaner line.",
        answers: { with: "cover", original: "umbrella.jpg" },
      }),
    );
    writeFileSync(originalPath, pictureFixture("jpeg", 2));
    const changedOriginal = await studio.run(coverPlan.yes);
    expect(changedOriginal).toMatchObject({
      causeCode: "DOMAIN_YES_MISMATCH",
      message: textWith("the original it answers"),
    });
    expect(existsSync(join(studio.stateRoot, "catalogue"))).toBe(false);
  });

  test("A4 & A10: missing original blocks make until restored, then deleting original after save still allows look and promote", async () => {
    const studio = makeHandInStudio();
    const originalPath = join(studio.home, "umbrella.png");
    const originalBytes = pictureFixture("png", 10);
    writeFileSync(originalPath, originalBytes);

    const planned = await planMeme(
      studio,
      topperConcept("umbrella.png"),
      handInFlags,
    );
    rmSync(originalPath);
    const refused = await studio.run(planned.yes);
    expect(refused).toMatchObject({
      causeCode: "DOMAIN_ORIGINAL_UNREADABLE",
      message: textWith('"umbrella.png"'),
    });

    writeFileSync(originalPath, originalBytes);
    const handInPath = textIn(planned.plan.data, "path");
    const done = await completeHandInRun(studio, planned.yes, handInPath, 99);
    expect(fieldIn(done.data, "answers")).toEqual({
      with: "topper",
      originalSha256: sha256Of(originalBytes),
    });

    rmSync(originalPath);
    const looked = await studio.run(["meme", "look", planned.run]);
    expect(looked.causeCode, looked.message).toBe("SUCCESS_UNCHANGED");
    expect(fieldIn(looked.data, "answers")).toEqual({
      with: "topper",
      originalSha256: sha256Of(originalBytes),
    });

    const promoted = await promoteMeme(studio, `art-${planned.run}`);
    expect(promoted.causeCode, promoted.message).toBe("SUCCESS_COMPLETED");
  });
});

describe("the original sits beside the Concept file", () => {
  test("it is read from the Concept file's folder, not the folder the command runs in", async () => {
    const studio = skeleton();
    const folder = join(studio.home, "answers");
    mkdirSync(folder);
    const beside = pictureFixture("jpeg", 41);
    writeFileSync(join(folder, "umbrella.jpg"), beside);
    writeFileSync(
      join(studio.home, "umbrella.jpg"),
      pictureFixture("jpeg", 42),
    );
    const path = join(folder, "concept.json");
    writeFileSync(path, JSON.stringify(coverConcept("umbrella.jpg")));
    const planned = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      path,
    ]);
    expect(planned.causeCode, planned.message).toBe("SUCCESS_UNCHANGED");
    expect(fieldIn(planned.data, "answers")).toMatchObject({
      originalSha256: sha256Of(beside),
    });
  });
});

describe("SPEC check 5: a started Run waits for its original", () => {
  test("a missing or changed original stops a started Run, and putting it back finishes it with the same yes", async () => {
    const studio = makeHandInStudio();
    const originalPath = join(studio.home, "umbrella.png");
    const originalBytes = pictureFixture("png", 21);
    writeFileSync(originalPath, originalBytes);
    const planned = await planMeme(
      studio,
      topperConcept("umbrella.png"),
      handInFlags,
    );
    const waiting = await studio.run(planned.yes);
    expect(waiting.causeCode, waiting.message).toBe("DOMAIN_IMAGE_WAITING");
    writeFileSync(textIn(planned.plan.data, "path"), samplePng(22));
    const recordPath = join(
      studio.stateRoot,
      "catalogue",
      "artifacts",
      `art-${planned.run}.json`,
    );

    rmSync(originalPath);
    const missing = await studio.run(planned.yes);
    expect(missing.causeCode, missing.message).toBe(
      "DOMAIN_ORIGINAL_UNREADABLE",
    );
    expect(existsSync(recordPath)).toBe(false);

    writeFileSync(originalPath, pictureFixture("png", 23));
    const changed = await studio.run(planned.yes);
    expect(changed.causeCode, changed.message).toBe("DOMAIN_YES_MISMATCH");
    expect(existsSync(recordPath)).toBe(false);

    writeFileSync(originalPath, originalBytes);
    const saved = await studio.run(planned.yes);
    expect(saved.causeCode, saved.message).toBe("SUCCESS_COMPLETED");
    expect(existsSync(recordPath)).toBe(true);
  });
});

describe("A5, A6, A11 & SPEC check 4: Concept validation and original file refusals", () => {
  test("A11: topper without why is refused with repair; cover without why is accepted", async () => {
    const studio = skeleton();
    writeFileSync(join(studio.home, "umbrella.jpg"), pictureFixture("jpeg", 3));

    const path = writeConcept(studio, topperConcept("umbrella.jpg", null));
    const refused = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      path,
    ]);
    expect(refused).toMatchObject({
      causeCode: "DOMAIN_CONCEPT_UNREADABLE",
      message: textWith("why it beats the original"),
    });

    const cover = await planMeme(studio, coverConcept("umbrella.jpg"));
    expect(cover.plan.causeCode).toBe("SUCCESS_UNCHANGED");
  });

  test.each([
    ["slash path", "sub/umbrella.jpg"],
    ["backslash path", "sub\\umbrella.jpg"],
    ["dot", "."],
    ["dotdot", ".."],
    ["control char", "umb\nrella.jpg"],
    ["over 255 chars", `${"a".repeat(252)}.png`],
  ])(
    "A5: malformed original name (%s) is refused as DOMAIN_CONCEPT_UNREADABLE",
    async (_, badName) => {
      const studio = skeleton();
      const path = writeConcept(studio, coverConcept(badName));
      const refused = await studio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        path,
      ]);
      expect(refused).toMatchObject({
        causeCode: "DOMAIN_CONCEPT_UNREADABLE",
        message: textWith("answers.original"),
      });
    },
  );

  test.each([
    [
      "an unknown field",
      { with: "cover", original: "a.png", from: "x" },
      "unknown field",
    ],
    [
      "another kind of answer",
      { with: "sequel", original: "a.png" },
      "answers.with",
    ],
    ["no kind of answer", { original: "a.png" }, "answers.with"],
    ["a list", [], "not an object"],
    ["null", null, "not an object"],
  ])("answers with %s is refused", async (_, answers, words) => {
    const studio = skeleton();
    writeFileSync(join(studio.home, "a.png"), pictureFixture("png", 8));
    const path = writeConcept(studio, { ...madeUpConcept, answers });
    expect(
      await studio.run(["meme", "make", "plan", "--concept", path]),
    ).toMatchObject({
      causeCode: "DOMAIN_CONCEPT_UNREADABLE",
      message: textWith(words),
    });
  });

  test("an empty original is called empty", async () => {
    const studio = skeleton();
    writeFileSync(join(studio.home, "a.png"), "");
    const path = writeConcept(studio, coverConcept("a.png"));
    const refused = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      path,
    ]);
    expect(refused.message).toContain('"a.png" is empty');
  });

  test("A6: all seven picture formats are accepted", async () => {
    const studio = skeleton();
    for (let index = 0; index < samplePictureKinds.length; index += 1) {
      const kind = samplePictureKinds[index];
      if (kind === undefined) continue;
      const fileName = `sample-${kind}.bin`;
      writeFileSync(
        join(studio.home, fileName),
        pictureFixture(kind, index + 1),
      );
      const planned = await planMeme(studio, coverConcept(fileName));
      expect(planned.plan.causeCode, `${kind}: ${planned.plan.message}`).toBe(
        "SUCCESS_UNCHANGED",
      );
    }
  });

  const isRoot = typeof process.getuid === "function" && process.getuid() === 0;

  test.each([
    ["missing", () => undefined, () => undefined],
    [
      "not a picture",
      (path: string) =>
        writeFileSync(path, "just some plain words, not an image"),
      () => undefined,
    ],
    [
      "empty",
      (path: string) => writeFileSync(path, new Uint8Array(0)),
      () => undefined,
    ],
    [
      "over 20 MiB",
      (path: string) => {
        const big = new Uint8Array(pictureByteLimit + 1);
        big.set(pictureFixture("jpeg", 5), 0);
        writeFileSync(path, big);
      },
      () => undefined,
    ],
    [
      "symlink",
      (path: string, home: string) => {
        const target = join(home, "real-target.jpg");
        writeFileSync(target, pictureFixture("jpeg", 6));
        symlinkSync(target, path);
      },
      () => undefined,
    ],
    ...(isRoot
      ? []
      : [
          [
            "no permission",
            (path: string) => {
              writeFileSync(path, pictureFixture("jpeg", 7));
              chmodSync(path, 0o000);
            },
            (path: string) => {
              if (existsSync(path)) chmodSync(path, 0o600);
            },
          ] as const,
        ]),
  ])(
    "SPEC check 4: refuses %s at plan and at meme make",
    async (_, sabotage, cleanup) => {
      const studio = skeleton();
      const fileName = "target.jpg";
      const filePath = join(studio.home, fileName);
      const validBytes = pictureFixture("jpeg", 11);

      writeFileSync(filePath, validBytes);
      const planned = await planMeme(studio, coverConcept(fileName));
      rmSync(filePath);

      try {
        sabotage(filePath, studio.home);
        const atPlan = await studio.run([
          "meme",
          "make",
          "plan",
          "--concept",
          planned.path,
        ]);
        expect(atPlan).toMatchObject({
          causeCode: "DOMAIN_ORIGINAL_UNREADABLE",
          message: textWith(`"${fileName}"`),
        });

        const atMake = await studio.run(planned.yes);
        expect(atMake).toMatchObject({
          causeCode: "DOMAIN_ORIGINAL_UNREADABLE",
          message: textWith(`"${fileName}"`),
        });
        expect(existsSync(join(studio.stateRoot, "catalogue"))).toBe(false);
      } finally {
        cleanup(filePath);
      }
    },
  );
});
