import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { parsePictureBytes } from "../src/shared/picture-bytes.ts";
import { sha256Of } from "../src/keep/rules.ts";
import {
  containsBytes,
  filesContainingBytes,
  listFilesRecursively,
  pictureFixture,
  samplePictureKinds,
} from "./support/answer-pictures.ts";
import { FakeImageStudio } from "./support/fakes/image-studio.ts";
import { FakeKeep } from "./support/fakes/keep.ts";
import {
  fieldIn,
  handInFlags,
  setTestSpendingCap,
  madeUpConcept,
  planMeme,
  planPromoteMeme,
  samplePng,
  stringListIn,
  textIn,
} from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

const sourceCli = resolve(import.meta.dir, "../src/cli.ts");

function invokeJson(home: string, ...argv: readonly string[]) {
  const ran = Bun.spawnSync([process.execPath, sourceCli, ...argv, "--json"], {
    cwd: home,
    env: {
      ...process.env,
      HOME: home,
      XDG_STATE_HOME: join(home, "state"),
      XDG_CONFIG_HOME: join(home, "config"),
      XDG_CACHE_HOME: join(home, "cache"),
      NO_COLOR: "1",
    },
    stdout: "pipe",
    stderr: "pipe",
    timeout: 20_000,
  });
  const raw: unknown = JSON.parse(ran.stdout.toString());
  const result: unknown = Reflect.get(Object(raw), "result");
  return {
    exitCode: ran.exitCode,
    stderr: ran.stderr.toString(),
    message: textIn(raw, "message"),
    causeCode: textIn(result, "causeCode"),
    data: fieldIn(result, "data"),
  };
}

describe("A7 & A8: whole answer journeys never keep or send the original", () => {
  test("A7: hand-in topper through real CLI and FakeKeep never copies, keeps or modifies the original", async () => {
    const home = testFolder("ans-journey-");
    const originalName = "umbrella-sent.png";
    const originalPath = join(home, originalName);
    const originalBytes = pictureFixture(
      "png",
      2026,
      "private sender note inside png",
    );
    writeFileSync(originalPath, originalBytes);
    const beforeStat = statSync(originalPath);
    const cleaned = parsePictureBytes(originalBytes);
    if (!cleaned.ok) throw new Error(cleaned.cause);
    const needles = [originalBytes, cleaned.value];

    const conceptPath = join(home, "topper.json");
    writeFileSync(
      conceptPath,
      JSON.stringify({
        ...madeUpConcept,
        why: "Turns the umbrella line back on the rain.",
        answers: { with: "topper", original: originalName },
      }),
    );

    const planned = invokeJson(
      home,
      "meme",
      "make",
      "plan",
      "--concept",
      conceptPath,
      ...handInFlags,
    );
    expect(
      { exitCode: planned.exitCode, causeCode: planned.causeCode },
      planned.message,
    ).toEqual({
      exitCode: 0,
      causeCode: "SUCCESS_UNCHANGED",
    });
    const run = textIn(planned.data, "run");
    const handInPath = textIn(planned.data, "path");
    const yes = stringListIn(planned.data, "yesCommand");
    expect(fieldIn(planned.data, "answers")).toEqual({
      with: "topper",
      original: originalName,
      originalSha256: sha256Of(originalBytes),
    });

    mkdirSync(join(home, "state", "agent-content-studio", "hand-in"), {
      recursive: true,
    });
    writeFileSync(handInPath, samplePng(404));
    const made = invokeJson(home, ...yes);
    expect(
      { exitCode: made.exitCode, causeCode: made.causeCode },
      made.message,
    ).toEqual({
      exitCode: 0,
      causeCode: "SUCCESS_COMPLETED",
    });
    expect(fieldIn(made.data, "answers")).toEqual({
      with: "topper",
      originalSha256: sha256Of(originalBytes),
    });

    const looked = invokeJson(home, "meme", "look", run);
    expect(looked.causeCode, looked.message).toBe("SUCCESS_UNCHANGED");
    expect(fieldIn(looked.data, "answers")).toEqual({
      with: "topper",
      originalSha256: sha256Of(originalBytes),
    });

    const stateBase = join(home, "state", "agent-content-studio");
    const keep = new FakeKeep();
    const promoter = skeleton({ stateFolder: stateBase, keep });
    const promotePlan = await planPromoteMeme(promoter, `art-${run}`);
    const promoted = await promoter.run(promotePlan.yes);
    expect(promoted.causeCode, promoted.message).toBe("SUCCESS_COMPLETED");
    expect(keep.puts).toHaveLength(1);

    const keptCopy = keep.puts[0];
    if (keptCopy === undefined) throw new Error("Expected one Keep copy.");
    for (const file of keptCopy.files) {
      expect(
        needles.some((needle) => containsBytes(file.bytes, needle)),
        `Keep file ${file.path} unexpectedly held original bytes`,
      ).toBe(false);
    }

    expect(filesContainingBytes(stateBase, needles)).toEqual([]);

    const afterStat = statSync(originalPath);
    expect(readFileSync(originalPath).equals(Buffer.from(originalBytes))).toBe(
      true,
    );
    expect(afterStat.mode).toBe(beforeStat.mode);
    expect(afterStat.mtimeMs).toBe(beforeStat.mtimeMs);

    const plantedPath = join(stateBase, "planted-control.bin");
    writeFileSync(plantedPath, originalBytes);
    expect(filesContainingBytes(stateBase, needles)).toEqual([plantedPath]);
    rmSync(plantedPath);
  });

  test("A8: drawing Studio request never carries with, original name, fingerprint or original bytes", async () => {
    const fake = new FakeImageStudio();
    const studio = skeleton({ imageStudio: fake });
    await setTestSpendingCap(studio.stateRoot);
    const originalName = "secret-original-77.jpg";
    const originalBytes = pictureFixture("jpeg", 77);
    const originalSha = sha256Of(originalBytes);
    writeFileSync(join(studio.home, originalName), originalBytes);

    const planned = await planMeme(studio, {
      ...madeUpConcept,
      why: "Tighter punchline.",
      answers: { with: "topper", original: originalName },
    });
    const made = await studio.run(planned.yes);
    expect(made.causeCode, made.message).toBe("SUCCESS_COMPLETED");
    expect(fake.sent).toHaveLength(1);

    const sentRequest = fake.sent[0];
    if (sentRequest === undefined)
      throw new Error("Expected one sent request.");
    expect(Object.keys(sentRequest).toSorted()).toEqual([
      "caption",
      "prompt",
      "quality",
      "references",
      "run",
      "size",
    ]);
    const serialized = JSON.stringify(sentRequest);
    expect(serialized).not.toContain(originalName);
    expect(serialized).not.toContain(originalSha);
    expect(serialized).not.toContain("topper");
    expect(serialized).not.toContain("answers");
    for (const ref of sentRequest.references) {
      expect(containsBytes(ref.bytes, originalBytes)).toBe(false);
    }
  });
});

const trialDamages = [
  "none",
  "remove-original",
  "swap-original-bytes",
  "replace-with-text",
  "replace-with-symlink",
  "flip-kind",
] as const;

type TrialDamage = (typeof trialDamages)[number];

function applyTrialDamage(input: {
  readonly damage: TrialDamage;
  readonly trial: number;
  readonly home: string;
  readonly filePath: string;
  readonly conceptPath: string;
  readonly withKind: "cover" | "topper";
  readonly fileName: string;
  readonly pictureKind: (typeof samplePictureKinds)[number];
  readonly originalBytes: Uint8Array;
  readonly concept: Readonly<Record<string, unknown>>;
}): void {
  const {
    damage,
    trial,
    home,
    filePath,
    conceptPath,
    withKind,
    fileName,
    pictureKind,
    originalBytes,
    concept,
  } = input;
  switch (damage) {
    case "none":
      return;
    case "remove-original":
      rmSync(filePath);
      return;
    case "swap-original-bytes":
      writeFileSync(filePath, pictureFixture(pictureKind, 500 + trial));
      return;
    case "replace-with-text":
      writeFileSync(filePath, "not a picture anymore");
      return;
    case "replace-with-symlink": {
      const other = join(home, `other-${String(trial)}.bin`);
      writeFileSync(other, originalBytes);
      rmSync(filePath);
      symlinkSync(other, filePath);
      return;
    }
    case "flip-kind":
      writeFileSync(
        conceptPath,
        JSON.stringify({
          ...concept,
          answers: {
            with: withKind === "cover" ? "topper" : "cover",
            original: fileName,
          },
        }),
      );
      return;
    default: {
      const unhandled: never = damage;
      return unhandled;
    }
  }
}

describe("generated class test over cover/topper, picture types and changes between plan and yes", () => {
  const seed = 20261227;
  test(`every trial (seed ${String(seed)}) either saves with the right fingerprint or refuses with user state unchanged`, async () => {
    let state = seed >>> 0;
    const nextInt = (limit: number): number => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state % limit;
    };

    for (let trial = 0; trial < 18; trial += 1) {
      const studio = skeleton();
      const withKind = nextInt(2) === 0 ? "cover" : "topper";
      const pictureKind =
        samplePictureKinds[nextInt(samplePictureKinds.length)] ?? "png";
      const damage = trialDamages[trial % trialDamages.length] ?? "none";
      const fileName = `trial-${String(trial)}.${pictureKind}`;
      const filePath = join(studio.home, fileName);
      const originalBytes = pictureFixture(pictureKind, 100 + trial);
      const originalSha = sha256Of(originalBytes);
      writeFileSync(filePath, originalBytes);

      const concept = {
        ...madeUpConcept,
        why: "Cleaner punchline for this trial.",
        answers: { with: withKind, original: fileName },
      };
      const planned = await planMeme(studio, concept);
      applyTrialDamage({
        damage,
        trial,
        home: studio.home,
        filePath,
        conceptPath: planned.path,
        withKind,
        fileName,
        pictureKind,
        originalBytes,
        concept,
      });

      if (damage === "none") await setTestSpendingCap(studio.stateRoot);
      const made = await studio.run(planned.yes);
      const label = `seed=${String(seed)} trial=${String(trial)} with=${withKind} picture=${pictureKind} damage=${damage}`;
      if (damage === "none") {
        expect(made.causeCode, `${label}: ${made.message}`).toBe(
          "SUCCESS_COMPLETED",
        );
        expect(fieldIn(made.data, "answers"), label).toEqual({
          with: withKind,
          originalSha256: originalSha,
        });
      } else {
        expect(made.causeCode, `${label}: ${made.message}`).not.toBe(
          "SUCCESS_COMPLETED",
        );
        const stateFiles = existsSync(studio.stateRoot)
          ? listFilesRecursively(studio.stateRoot)
          : [];
        expect(stateFiles, label).toEqual([]);
      }
    }
  });
});
