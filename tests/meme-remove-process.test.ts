import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { RunKey } from "../src/artifact/rules.ts";
import { Catalogue } from "../src/catalogue/catalogue.ts";
import { PictureProgramStudio } from "../src/image-studio/image-studio.ts";
import { FakeCredentials } from "./support/fakes/credentials.ts";
import { planRemove, snapshotTree } from "./support/meme-remove.ts";
import { madeUpConcept, planMeme, setTestSpendingCap } from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

const repoRoot = resolve(import.meta.dir, "..");

async function spawnLockHolder(
  picturesFolder: string,
  which: "command" | "program",
): Promise<{ readonly pid: number; readonly release: () => Promise<void> }> {
  const script = `
    import { studioLock } from ${JSON.stringify(join(repoRoot, "src/image-studio/studio-lock.ts"))};
    const taken = ${JSON.stringify(which)} === "command"
      ? studioLock.takeCommand(${JSON.stringify(picturesFolder)})
      : studioLock.takeProgram(${JSON.stringify(picturesFolder)});
    if (taken.status !== "taken") {
      console.error("Failed to acquire lock:", taken);
      process.exit(2);
    }
    process.stdout.write("LOCKED\\n");
    await new Promise((done) => {
      process.stdin.resume();
      process.stdin.on("end", done);
      process.on("SIGTERM", done);
    });
    taken.lock.release();
  `;
  const proc = Bun.spawn([process.execPath, "-e", script], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: process.env,
  });
  const reader = proc.stdout.getReader();
  let output = "";
  while (!output.includes("LOCKED")) {
    const chunk = await reader.read();
    if (chunk.done) {
      const err = await new Response(proc.stderr).text();
      throw new Error(`Lock holder exited early: ${err}`);
    }
    output += new TextDecoder().decode(chunk.value);
  }
  reader.releaseLock();
  return {
    pid: proc.pid,
    release: async () => {
      try {
        await proc.stdin.end();
      } catch {
        process.kill(proc.pid, "SIGTERM");
      }
      await proc.exited;
    },
  };
}

describe("meme remove real-process coordination (promises 8 P and 9 P)", () => {
  test("promise 8 P: while another process holds command.lock or program.lock, removal is refused and no byte changes", async () => {
    for (const lockKind of ["command", "program"] as const) {
      const picturesFolder = testFolder(`remove-p8-pic-${lockKind}-`);
      const privateFolder = testFolder(`remove-p8-priv-${lockKind}-`);
      const picStudio = new PictureProgramStudio({
        picturesFolder,
        credentials: new FakeCredentials(new Map()),
        program: "/bin/false",
        credential: "unused",
        now: () => Date.UTC(2026, 11, 15, 10, 0, 0),
      });
      const studio = skeleton({
        privateFolder,
        imageStudioPort: () => picStudio,
        initialNow: Date.UTC(2026, 11, 15, 10, 0, 0),
      });
      let holder:
        | { readonly pid: number; readonly release: () => Promise<void> }
        | undefined;
      try {
        const cat = new Catalogue(join(studio.stateRoot, "catalogue"));
        const runKey = RunKey.parse(`run-lock-${lockKind}`);
        if (!runKey.ok) throw new Error("Expected key");
        await cat.writeRun({
          kind: "active",
          run: runKey.value,
          requestSha256: "f".repeat(64),
          askedBy: "sam",
          imageStudio: {
            kind: "studio",
            studio: picStudio.capabilities.studio,
          },
          spending: {
            order: 1,
            day: "2026-12-15",
            month: "2026-12",
            reserveCost: 70_000,
            settleCost: 70_000,
            ending: "done",
            causeCode: null,
          },
        });
        const runDir = join(picturesFolder, runKey.value.text);
        mkdirSync(runDir, { recursive: true });
        writeFileSync(
          join(runDir, "request.json"),
          JSON.stringify({ run: runKey.value.text }),
        );

        const planned = await planRemove(studio, runKey.value.text);
        holder = await spawnLockHolder(picturesFolder, lockKind);

        const beforeCat = snapshotTree(join(studio.stateRoot, "catalogue"));
        const beforePic = snapshotTree(runDir);

        const refused = await studio.run(planned.yes);
        expect(refused.outcome).toBe("refused");
        expect(refused.message).toMatch(/drawn|drawing|lock|busy/i);

        expect(snapshotTree(join(studio.stateRoot, "catalogue"))).toEqual(
          beforeCat,
        );
        expect(snapshotTree(runDir)).toEqual(beforePic);

        await holder.release();
        holder = undefined;

        const finished = await studio.run(planned.yes);
        expect(finished.causeCode, finished.message).toBe("SUCCESS_COMPLETED");
        expect(existsSync(runDir)).toBe(false);
      } finally {
        if (holder !== undefined) await holder.release();
        rmSync(studio.home, { recursive: true, force: true });
        rmSync(picturesFolder, { recursive: true, force: true });
        rmSync(privateFolder, { recursive: true, force: true });
      }
    }
  });

  test("promise 9 P: concurrent meme make and meme remove in two real processes never leave a picture sent for a removed Run without its cost", async () => {
    const sharedState = testFolder("remove-p9-state-");
    const setupStudio = skeleton({
      stateFolder: sharedState,
      initialNow: Date.UTC(2026, 11, 15, 10, 0, 0),
    });
    try {
      await setTestSpendingCap(sharedState, "5.00");
      const p1 = await planMeme(setupStudio, madeUpConcept);
      expect((await setupStudio.run(p1.yes)).causeCode).toBe(
        "SUCCESS_COMPLETED",
      );
      const p2 = await planMeme(setupStudio, madeUpConcept, [
        "--try-again",
        p1.run,
      ]);

      const secondTryHolder = Bun.spawn(
        [
          process.execPath,
          "-e",
          `
            import { skeleton } from ${JSON.stringify(join(repoRoot, "tests/support/skeleton.ts"))};
            import { FakeImageStudio } from ${JSON.stringify(join(repoRoot, "tests/support/fakes/image-studio.ts"))};
            const img = new FakeImageStudio();
            const origDraw = img.draw.bind(img);
            img.draw = async (req, yes, sig) => {
              process.stdout.write("HELD\\n");
              await new Promise((done) => {
                process.stdin.resume();
                process.stdin.on("end", done);
                process.on("SIGTERM", done);
              });
              return origDraw(req, yes, sig);
            };
            const studio = skeleton({
              stateFolder: ${JSON.stringify(sharedState)},
              imageStudioPort: () => img,
              initialNow: ${String(Date.UTC(2026, 11, 15, 10, 0, 0))},
            });
            await studio.run(${JSON.stringify(p2.yes)});
          `,
        ],
        { stdin: "pipe", stdout: "pipe", stderr: "pipe", env: process.env },
      );
      try {
        const reader = secondTryHolder.stdout.getReader();
        let text = "";
        while (!text.includes("HELD")) {
          const chunk = await reader.read();
          if (chunk.done) {
            const err = await new Response(secondTryHolder.stderr).text();
            throw new Error(`secondTryHolder exited early: ${err}`);
          }
          text += new TextDecoder().decode(chunk.value);
        }
        reader.releaseLock();
        const plannedWhileMaking = await planRemove(setupStudio, p1.run);
        const heldCheck = await setupStudio.run(plannedWhileMaking.yes);
        expect(heldCheck.causeCode).toBe("DOMAIN_CHANGE_HELD");
      } finally {
        try {
          await secondTryHolder.stdin.end();
        } catch {
          process.kill(secondTryHolder.pid, "SIGTERM");
        }
        await secondTryHolder.exited;
      }

      const cat = new Catalogue(join(sharedState, "catalogue"));
      const r2Key = RunKey.parse(p2.run);
      if (!r2Key.ok) throw new Error("Expected key");
      const finalR2 = cat.run(r2Key.value);
      if (finalR2.kind !== "found" || finalR2.value.kind !== "active")
        throw new Error("The second try is not active before its removal.");
      expect(finalR2.value.spending?.ending).toBe("done");
      expect(finalR2.value.spending?.settleCost).toBeGreaterThan(0);

      const plannedAfter = await planRemove(setupStudio, p1.run);
      const removedAfter = await setupStudio.run(plannedAfter.yes);
      expect(removedAfter.causeCode, removedAfter.message).toBe(
        "SUCCESS_COMPLETED",
      );
      const shrunkR2 = cat.run(r2Key.value);
      if (shrunkR2.kind !== "found" || shrunkR2.value.kind !== "left")
        throw new Error("The second try did not shrink.");
      expect(shrunkR2.value.spending?.cost).toBeGreaterThan(0);
      expect(shrunkR2.value.spending?.ending).toBe("done");
    } finally {
      rmSync(setupStudio.home, { recursive: true, force: true });
      rmSync(sharedState, { recursive: true, force: true });
    }
  });
});
