import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  completeHandInRun,
  handInFlags,
  madeUpConcept,
  makeHandInStudio,
  planMeme,
  promoteMeme,
  samplePng,
  setTestSpendingCap,
  stringListIn,
  textIn,
} from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";

describe("F1 and F2: orphan artifact files block reuse, partial saves resume, and plan-again advice stays valid", () => {
  test("F1: a yes cannot take a try 2 number whose preview or final picture is still in artifacts/ after both records are removed", async () => {
    for (const stage of ["preview", "final"] as const) {
      const studio = skeleton();
      await setTestSpendingCap(studio.stateRoot);
      const p1 = await planMeme(studio, madeUpConcept);
      expect((await studio.run(p1.yes)).causeCode).toBe("SUCCESS_COMPLETED");

      const cA = join(studio.home, `a-${stage}.json`);
      const cB = join(studio.home, `b-${stage}.json`);
      writeFileSync(
        cA,
        JSON.stringify({ ...madeUpConcept, caption: `Plan A ${stage}` }),
      );
      writeFileSync(
        cB,
        JSON.stringify({ ...madeUpConcept, caption: `Plan B ${stage}` }),
      );
      const planA = await studio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        cA,
        "--try-again",
        p1.run,
      ]);
      const planB = await studio.run([
        "meme",
        "make",
        "plan",
        "--concept",
        cB,
        "--try-again",
        p1.run,
      ]);
      const run2 = textIn(planA.data, "run");
      expect(textIn(planB.data, "run")).toBe(run2);
      const yesA = stringListIn(planA.data, "yesCommand");
      const yesB = stringListIn(planB.data, "yesCommand");

      expect((await studio.run(yesA)).causeCode).toBe("SUCCESS_COMPLETED");
      if (stage === "final") {
        expect((await promoteMeme(studio, `art-${run2}`)).causeCode).toBe(
          "SUCCESS_COMPLETED",
        );
      }

      const picturePath = join(
        studio.stateRoot,
        "catalogue",
        "artifacts",
        `art-${run2}.${stage}.png`,
      );
      const savedBytes = new Uint8Array(readFileSync(picturePath));
      rmSync(join(studio.stateRoot, "catalogue", "runs", `${run2}.json`));
      rmSync(
        join(studio.stateRoot, "catalogue", "artifacts", `art-${run2}.json`),
      );
      if (stage === "final") {
        rmSync(
          join(
            studio.stateRoot,
            "catalogue",
            "artifacts",
            `art-${run2}.preview.png`,
          ),
        );
      }

      const refused = await studio.run(yesB);
      expect(refused.causeCode, stage).toBe("DOMAIN_RUN_USED");
      expect(refused.transactionState, stage).toBe("unchanged");
      expect(refused.message, stage).toContain("meme look");
      expect(refused.message, stage).toContain(p1.run);
      expect(
        existsSync(join(studio.stateRoot, "catalogue", "runs", `${run2}.json`)),
        stage,
      ).toBe(false);
      expect<Uint8Array>(
        new Uint8Array(readFileSync(picturePath)),
        stage,
      ).toEqual(savedBytes);
    }
  });

  test("F1: try 1 with an orphan artifact file and no Run record is also refused with DOMAIN_RUN_USED, and unlisted artifacts/ refuses with DOMAIN_STATE_UNREADABLE", async () => {
    const studio = makeHandInStudio();
    const p1 = await planMeme(studio, madeUpConcept, [...handInFlags]);
    const artifactsDir = join(studio.stateRoot, "catalogue", "artifacts");
    mkdirSync(artifactsDir, { recursive: true });
    const orphanPath = join(artifactsDir, `art-${p1.run}.preview.png`);
    const orphanBytes = samplePng(41);
    writeFileSync(orphanPath, orphanBytes);

    const refused = await studio.run(p1.yes);
    expect(refused.causeCode).toBe("DOMAIN_RUN_USED");
    expect(refused.transactionState).toBe("unchanged");
    expect(
      existsSync(join(studio.stateRoot, "catalogue", "runs", `${p1.run}.json`)),
    ).toBe(false);
    expect<Uint8Array>(new Uint8Array(readFileSync(orphanPath))).toEqual(
      orphanBytes,
    );

    const p2 = await planMeme(
      studio,
      { ...madeUpConcept, caption: "Unlisted" },
      [...handInFlags],
    );
    chmodSync(artifactsDir, 0o100);
    try {
      const unlisted = await studio.run(p2.yes);
      expect(unlisted.causeCode).toBe("DOMAIN_STATE_UNREADABLE");
      expect(unlisted.transactionState).toBe("unchanged");
    } finally {
      chmodSync(artifactsDir, 0o700);
    }
  });

  test("F1: a Run whose own record exists and stopped part way through saving still finishes with its own yes", async () => {
    const studio = skeleton();
    await setTestSpendingCap(studio.stateRoot);
    const p1 = await planMeme(studio, madeUpConcept);
    expect((await studio.run(p1.yes)).causeCode).toBe("SUCCESS_COMPLETED");

    const p2 = await planMeme(
      studio,
      { ...madeUpConcept, caption: "Partial save" },
      ["--try-again", p1.run],
    );
    expect((await studio.run(p2.yes)).causeCode).toBe("SUCCESS_COMPLETED");
    rmSync(
      join(studio.stateRoot, "catalogue", "artifacts", `art-${p2.run}.json`),
    );

    const finished = await studio.run(p2.yes);
    expect(finished.causeCode, finished.message).toBe("SUCCESS_COMPLETED");
  });

  test("F2: DOMAIN_RUN_USED and DOMAIN_RUN_LABEL_CHANGED for try 2+ name the refused Run key when its record is readable", async () => {
    const studio = makeHandInStudio();
    const p1 = await planMeme(studio, madeUpConcept, [...handInFlags]);
    await completeHandInRun(studio, p1.yes, textIn(p1.plan.data, "path"), 61);

    const cA = join(studio.home, "f2-a.json");
    const cB = join(studio.home, "f2-b.json");
    writeFileSync(cA, JSON.stringify({ ...madeUpConcept, caption: "F2 A" }));
    writeFileSync(cB, JSON.stringify({ ...madeUpConcept, caption: "F2 B" }));
    const planA = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      cA,
      "--try-again",
      p1.run,
      ...handInFlags,
    ]);
    const planB = await studio.run([
      "meme",
      "make",
      "plan",
      "--concept",
      cB,
      "--try-again",
      p1.run,
      ...handInFlags,
    ]);
    const run2 = textIn(planA.data, "run");
    const yesA = stringListIn(planA.data, "yesCommand");
    const yesB = stringListIn(planB.data, "yesCommand");

    expect((await studio.run(yesA)).causeCode).toBe("DOMAIN_IMAGE_WAITING");
    rmSync(join(studio.stateRoot, "catalogue", "runs", `${p1.run}.json`));

    const usedRefused = await studio.run(yesB);
    expect(usedRefused.causeCode).toBe("DOMAIN_RUN_USED");
    expect(usedRefused.message).toContain(`--try-again ${run2}`);

    const yesAWithoutAskedBy = yesA.filter(
      (part, index, list) =>
        part !== "--asked-by" && list[index - 1] !== "--asked-by",
    );
    const labelRefused = await studio.run([
      ...yesAWithoutAskedBy,
      "--asked-by",
      "alex-example",
    ]);
    expect(labelRefused.causeCode).toBe("DOMAIN_RUN_LABEL_CHANGED");
    expect(labelRefused.message).toContain(`--try-again ${run2}`);
  });
});
