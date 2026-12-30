import { describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { requestKeyFor, RunKey } from "../src/artifact/rules.ts";
import { Catalogue } from "../src/catalogue/catalogue.ts";
import { parseRun, runJson } from "../src/catalogue/run-record.ts";
import { changeRunWithSpendingLock } from "../src/spending/change.ts";
import { withSpendingLock } from "../src/spending/lock.ts";
import { FakeImageStudio } from "./support/fakes/image-studio.ts";
import {
  addReaction,
  makeApprovedMeme,
  planRemove,
  snapshotTree,
} from "./support/meme-remove.ts";
import { makePicture } from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

function runKey(text: string): RunKey {
  const parsed = RunKey.parse(text);
  if (!parsed.ok) throw new Error(parsed.cause);
  return parsed.value;
}

function recordWith(runs: readonly string[], onlyThisTry: boolean) {
  const run = runKey("moon");
  return runJson({
    kind: "active",
    run,
    requestSha256: "a".repeat(64),
    askedBy: "sam",
    imageStudio: { kind: "studio", studio: "fake-image-studio" },
    removeMark: {
      yes: "b".repeat(64),
      runs: runs.map(runKey),
      target: run,
      onlyThisTry,
      unfinishedCopies: [{ run, contentHash: "c".repeat(64) }],
      privateFolder: null,
    },
  });
}

describe("a saved removal plan must fit its own meme", () => {
  test("a plan for this meme's tries is read back whole", () => {
    const saved = recordWith(["moon", "moon-try-2"], false);
    const parsed = parseRun(saved);
    if (parsed === undefined) throw new Error("The record was refused.");
    expect(runJson(parsed)).toEqual(saved);
  });

  for (const { name, runs, onlyThisTry } of [
    {
      name: "two tries for one",
      runs: ["moon", "moon-try-2"],
      onlyThisTry: true,
    },
    { name: "not its own target", runs: ["moon-try-2"], onlyThisTry: false },
  ])
    test(`a plan that names ${name} is refused as damaged`, () => {
      expect(parseRun(recordWith(runs, onlyThisTry))).toBeUndefined();
    });
});

class StudioThatKeepsRuns extends FakeImageStudio {
  keepsRuns = true;
  override remove(run: RunKey) {
    return this.keepsRuns
      ? Promise.resolve({ kind: "cleared" as const, left: [] })
      : super.remove(run);
  }
}

describe("a removal checks before it goes on", () => {
  test("when the image Studio still holds the Run after clearing it, later copies stay and the command can finish", async () => {
    const imageStudio = new StudioThatKeepsRuns();
    const studio = skeleton({ imageStudio });
    const { run } = await makeApprovedMeme(studio);
    const catalogue = new Catalogue(join(studio.stateRoot, "catalogue"));
    const planned = await planRemove(studio, run);
    const concepts = snapshotTree(join(catalogue.root, "concepts"));
    const stopped = await studio.run(planned.yes);
    expect(stopped.causeCode, stopped.message).toBe(
      "DOMAIN_CHANGE_UNCONFIRMED",
    );
    expect(stopped.message).toContain("still answers");
    expect(snapshotTree(join(catalogue.root, "concepts"))).toEqual(concepts);
    imageStudio.keepsRuns = false;
    const done = await studio.run(planned.yes);
    expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
    expect((await imageStudio.look(runKey(run))).kind).toBe("not-sent");
    rmSync(studio.home, { recursive: true, force: true });
  });

  test("a saved plan that names another meme removes nothing", async () => {
    const studio = skeleton();
    const { run } = await makeApprovedMeme(studio);
    const { run: other } = await makeApprovedMeme(studio);
    const catalogue = new Catalogue(join(studio.stateRoot, "catalogue"));
    const planned = await planRemove(studio, run);
    const found = catalogue.run(runKey(run));
    if (found.kind !== "found" || found.value.kind !== "active")
      throw new Error("The Run record is not active.");
    await catalogue.writeRun({
      ...found.value,
      removeMark: {
        yes: planned.fingerprint,
        runs: [runKey(run), runKey(other)],
        target: runKey(run),
        onlyThisTry: false,
        unfinishedCopies: [],
        privateFolder: null,
      },
    });
    const before = snapshotTree(catalogue.root);
    const refused = await studio.run(planned.yes);
    expect(refused.causeCode, refused.message).toBe("DOMAIN_STATE_UNREADABLE");
    expect(refused.message).toContain(other);
    expect(snapshotTree(catalogue.root)).toEqual(before);
    rmSync(studio.home, { recursive: true, force: true });
  });

  test("a Reaction added after the plan needs a fresh yes, and stays until then", async () => {
    const privateFolder = testFolder("remove-late-reaction-");
    const studio = skeleton({ privateFolder });
    const { run } = await makeApprovedMeme(studio);
    const planned = await planRemove(studio, run);
    await addReaction(studio, run, ["--from", "recipient", "--as", "loved"]);
    const before = snapshotTree(privateFolder);
    const refused = await studio.run(planned.yes);
    expect(refused.causeCode, refused.message).toBe("DOMAIN_YES_MISMATCH");
    expect(snapshotTree(privateFolder)).toEqual(before);
    rmSync(studio.home, { recursive: true, force: true });
    rmSync(privateFolder, { recursive: true, force: true });
  });

  test("a removal that began with one private folder will not finish with another", async () => {
    const privateFolder = testFolder("remove-folder-change-");
    const studio = skeleton({ privateFolder });
    const { run } = await makeApprovedMeme(studio);
    const catalogue = new Catalogue(join(studio.stateRoot, "catalogue"));
    const planned = await planRemove(studio, run);
    const found = catalogue.run(runKey(run));
    if (found.kind !== "found" || found.value.kind !== "active")
      throw new Error("The Run record is not active.");
    await catalogue.writeRun({
      ...found.value,
      removeMark: {
        yes: planned.fingerprint,
        runs: [runKey(run)],
        target: runKey(run),
        onlyThisTry: false,
        unfinishedCopies: [],
        privateFolder: "/made-up/earlier",
      },
    });
    const before = snapshotTree(catalogue.root);
    const refused = await studio.run(planned.yes);
    expect(refused.causeCode, refused.message).toBe("DOMAIN_RUN_USED");
    expect(refused.message).toContain("/made-up/earlier");
    expect(refused.message.endsWith(planned.fingerprint)).toBe(true);
    expect(snapshotTree(catalogue.root)).toEqual(before);
    rmSync(studio.home, { recursive: true, force: true });
    rmSync(privateFolder, { recursive: true, force: true });
  });

  test("a damaged audio Job for the same Run refuses the plan", async () => {
    const studio = skeleton();
    const run = await makePicture(studio);
    const job = join(
      studio.stateRoot,
      "catalogue",
      "jobs",
      `${requestKeyFor(run, "preview").replace(":", ".")}.json`,
    );
    mkdirSync(dirname(job), { recursive: true });
    writeFileSync(job, "{");
    const refused = await studio.run(["meme", "remove", "plan", run]);
    expect(refused.causeCode, refused.message).toBe("DOMAIN_STATE_UNREADABLE");
    rmSync(studio.home, { recursive: true, force: true });
  });

  test("a cost saved while a Run record waits for the spending lock is kept", async () => {
    const studio = skeleton();
    const run = runKey(await makePicture(studio));
    const catalogue = new Catalogue(join(studio.stateRoot, "catalogue"));
    const released = Promise.withResolvers<void>();
    const clock = {
      now: () => 0,
      timeZone: "UTC",
      wait: () => released.promise,
    };
    const { signal } = new AbortController();
    let waiting: ReturnType<typeof changeRunWithSpendingLock> | undefined;
    await withSpendingLock(catalogue.root, clock, signal, async () => {
      waiting = changeRunWithSpendingLock({
        catalogue,
        clock,
        signal,
        run,
        change: (latest) => ({ ...latest, askedBy: `${latest.askedBy}-after` }),
      });
      const found = catalogue.run(run);
      if (found.kind !== "found") throw new Error("The Run record is missing.");
      await catalogue.writeRun({ ...found.value, askedBy: "saved-meanwhile" });
      return { ok: true, value: true };
    });
    released.resolve();
    expect(await waiting).toEqual({ ok: true, value: true });
    const back = catalogue.run(run);
    expect(back.kind === "found" ? back.value.askedBy : back.kind).toBe(
      "saved-meanwhile-after",
    );
    rmSync(studio.home, { recursive: true, force: true });
  });
});
