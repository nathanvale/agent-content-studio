import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { uuidFrom } from "../src/commands/uuid.ts";
import { readableYesSha256 } from "../src/keep/readable/rules.ts";
import { FakeKeep } from "./support/fakes/keep.ts";
import {
  fieldIn,
  madeUpConcept,
  planMeme,
  planPromoteMeme,
  setTestSpendingCap,
  textIn,
} from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";

const memesFolderId = "made-up-memes-folder-01";
const otherMemesFolderId = "made-up-memes-folder-02";

function writeSettings(stateRoot: string, settings: Record<string, unknown>) {
  mkdirSync(stateRoot, { recursive: true });
  writeFileSync(join(stateRoot, "settings.json"), JSON.stringify(settings));
}

function uuidRunSequence(isoUtc: string): () => string {
  let tail = 0;
  return () => {
    tail += 1;
    const ms = Date.parse(isoUtc);
    const random = new Uint8Array(10);
    random[9] = tail;
    return `run-${uuidFrom(ms, random)}`;
  };
}

async function makeMeme(
  studio: ReturnType<typeof skeleton>,
  concept: unknown,
): Promise<string> {
  await setTestSpendingCap(studio.stateRoot);
  const { run, yes } = await planMeme(studio, concept);
  const made = await studio.run(yes);
  expect(made.causeCode, made.message).toBe("SUCCESS_COMPLETED");
  return `art-${run}`;
}

describe("readable copy Settings, Plan, Promote and recovery", () => {
  test("without memes-folder, old yes works and Plan data explains how to set a folder", async () => {
    const studio = skeleton({
      runKey: uuidRunSequence("2026-12-24T01:00:00Z"),
    });
    const artifact = await makeMeme(studio, madeUpConcept);
    const { plan, fingerprint, yes } = await planPromoteMeme(studio, artifact);
    expect(yes).toEqual([
      "artifact",
      "promote",
      artifact,
      "--yes",
      fingerprint,
    ]);
    expect(textIn(plan.data, "readableCopyNote")).toContain("memes-folder");
    const promoted = await studio.run(yes);
    expect(promoted.causeCode, promoted.message).toBe("SUCCESS_COMPLETED");
    expect(fieldIn(promoted.data, "readableCopy")).toBeUndefined();
    expect(studio.fakes.keep.puts.length).toBe(1);
    expect(studio.fakes.keep.readableUploads.length).toBe(0);
  });

  test("memes-folder equal to keep-folder or malformed is refused in Plan", async () => {
    const keep = new FakeKeep();
    const studio = skeleton({
      keep,
      runKey: uuidRunSequence("2026-12-24T01:00:00Z"),
    });
    const artifact = await makeMeme(studio, madeUpConcept);

    writeSettings(studio.stateRoot, { "memes-folder": keep.keepFolder });
    const sameFolder = await studio.run([
      "artifact",
      "promote",
      "plan",
      artifact,
    ]);
    expect(sameFolder.causeCode).toBe("DOMAIN_KEEP_REFUSED");
    expect(sameFolder.message).toContain("keep-folder");

    writeSettings(studio.stateRoot, { "memes-folder": "bad" });
    const malformed = await studio.run([
      "artifact",
      "promote",
      "plan",
      artifact,
    ]);
    expect(malformed.causeCode).toBe("DOMAIN_KEEP_REFUSED");
    expect(malformed.message).toContain("memes-folder");
  });

  test("time zone: a Run made at 23:30 UTC uses the next day in Australia/Melbourne and does not drift after midnight", async () => {
    const keep = new FakeKeep({
      readableFolders: {
        [memesFolderId]: { name: "Beach Memes", shared: false },
      },
    });
    const studio = skeleton({
      keep,
      timeZone: "Australia/Melbourne",
      initialNow: Date.parse("2026-12-23T23:30:00Z"),
      runKey: uuidRunSequence("2026-12-23T23:30:00Z"),
    });
    writeSettings(studio.stateRoot, { "memes-folder": memesFolderId });
    const artifact = await makeMeme(studio, {
      ...madeUpConcept,
      name: "Beach umbrella meme",
    });
    const { plan, yes, fingerprint } = await planPromoteMeme(studio, artifact);
    expect(plan.message).toContain("Beach umbrella meme (2026-12-24).png");
    expect(plan.message).toContain("Beach Memes");
    expect(plan.message).not.toContain("Other people can see this folder.");
    const expectedYes = readableYesSha256({
      contentHash: fingerprint,
      folder: memesFolderId,
      fileName: "Beach umbrella meme (2026-12-24).png",
    });
    expect(yes).toEqual([
      "artifact",
      "promote",
      artifact,
      "--yes",
      expectedYes,
    ]);

    studio.setNow(Date.parse("2026-12-28T05:00:00Z"));
    const promoted = await studio.run(yes);
    expect(promoted.causeCode, promoted.message).toBe("SUCCESS_COMPLETED");
    const readableLink = textIn(promoted.data, "readableCopy", "link");
    const sealedLink = textIn(promoted.data, "link");
    expect(textIn(promoted.data, "readableCopy", "name")).toBe(
      "Beach umbrella meme (2026-12-24).png",
    );
    expect(promoted.message.indexOf(readableLink)).toBeGreaterThan(-1);
    expect(promoted.message.indexOf(sealedLink)).toBeGreaterThan(
      promoted.message.indexOf(readableLink),
    );
    expect(keep.puts.length).toBe(1);
    expect(keep.readableUploads.length).toBe(1);
  });

  test("Plan warns when the memes-folder is shared and refuses when unreachable", async () => {
    const keep = new FakeKeep({
      readableFolders: {
        [memesFolderId]: { name: "Family Memes", shared: true },
      },
    });
    const studio = skeleton({
      keep,
      timeZone: "UTC",
      runKey: uuidRunSequence("2026-12-24T12:00:00Z"),
    });
    writeSettings(studio.stateRoot, { "memes-folder": memesFolderId });
    const artifact = await makeMeme(studio, madeUpConcept);
    const { plan } = await planPromoteMeme(studio, artifact);
    expect(plan.message).toContain("Low tide, high hopes (2026-12-24).png");
    expect(plan.message).toContain("Family Memes");
    expect(plan.message).toContain("Other people can see this folder.");

    keep.readableLookError = {
      cause: "Drive is unreachable",
      repair: "Check your connection, then run this command again.",
    };
    const refused = await studio.run(["artifact", "promote", "plan", artifact]);
    expect(refused.causeCode).toBe("DOMAIN_KEEP_REFUSED");
    expect(refused.message).toContain("Drive is unreachable");
  });

  test("changing memes-folder or passing bare fingerprint after setting memes-folder invalidates --yes", async () => {
    const keep = new FakeKeep({
      readableFolders: {
        [memesFolderId]: { name: "Memes A", shared: false },
        [otherMemesFolderId]: { name: "Memes B", shared: false },
      },
    });
    const studio = skeleton({
      keep,
      timeZone: "UTC",
      runKey: uuidRunSequence("2026-12-24T12:00:00Z"),
    });
    writeSettings(studio.stateRoot, { "memes-folder": memesFolderId });
    const artifact = await makeMeme(studio, madeUpConcept);
    const { yes, fingerprint } = await planPromoteMeme(studio, artifact);

    const bare = await studio.run([
      "artifact",
      "promote",
      artifact,
      "--yes",
      fingerprint,
    ]);
    expect(bare.causeCode).toBe("DOMAIN_YES_MISMATCH");

    writeSettings(studio.stateRoot, { "memes-folder": otherMemesFolderId });
    const moved = await studio.run(yes);
    expect(moved.causeCode).toBe("DOMAIN_YES_MISMATCH");
  });

  test("two memes with the same words and date get two files, rerunning both keeps two, and v20 limit refuses", async () => {
    const keep = new FakeKeep({
      readableFolders: {
        [memesFolderId]: { name: "Memes", shared: false },
      },
    });
    const studio = skeleton({
      keep,
      timeZone: "UTC",
      runKey: uuidRunSequence("2026-12-24T10:00:00Z"),
    });
    writeSettings(studio.stateRoot, { "memes-folder": memesFolderId });

    const first = await makeMeme(studio, {
      ...madeUpConcept,
      name: "Beach umbrella meme",
    });
    const firstPlan = await planPromoteMeme(studio, first);
    expect(firstPlan.plan.message).toContain(
      "Beach umbrella meme (2026-12-24).png",
    );
    expect((await studio.run(firstPlan.yes)).causeCode).toBe(
      "SUCCESS_COMPLETED",
    );

    const second = await makeMeme(studio, {
      ...madeUpConcept,
      scene: "A second made-up crab with a blue umbrella",
      name: "Beach umbrella meme",
    });
    const secondPlan = await planPromoteMeme(studio, second);
    expect(secondPlan.plan.message).toContain(
      "Beach umbrella meme v2 (2026-12-24).png",
    );
    expect((await studio.run(secondPlan.yes)).causeCode).toBe(
      "SUCCESS_COMPLETED",
    );

    expect(
      keep.readableFilesIn(memesFolderId).map((entry) => entry.name),
    ).toEqual([
      "Beach umbrella meme (2026-12-24).png",
      "Beach umbrella meme v2 (2026-12-24).png",
    ]);

    expect((await studio.run(firstPlan.yes)).causeCode).toBe(
      "DOMAIN_IMAGE_FINAL",
    );
    expect((await studio.run(secondPlan.yes)).causeCode).toBe(
      "DOMAIN_IMAGE_FINAL",
    );
    expect(keep.readableFilesIn(memesFolderId).length).toBe(2);

    for (let version = 3; version <= 20; version += 1) {
      keep.seedReadableFile(
        memesFolderId,
        `Beach umbrella meme v${String(version)} (2026-12-24).png`,
        new TextEncoder().encode(`other-picture-${String(version)}`),
      );
    }
    const twentyFirst = await makeMeme(studio, {
      ...madeUpConcept,
      scene: "A twenty-first made-up crab on a pier",
      name: "Beach umbrella meme",
    });
    const full = await studio.run(["artifact", "promote", "plan", twentyFirst]);
    expect(full.causeCode).toBe("DOMAIN_KEEP_REFUSED");
    expect(full.message).toContain("v20");
  });

  test("if the name is taken by another picture between Plan and Promote, Promote refuses before writing and says to run Plan again", async () => {
    const keep = new FakeKeep({
      readableFolders: {
        [memesFolderId]: { name: "Memes", shared: false },
      },
    });
    const studio = skeleton({
      keep,
      timeZone: "UTC",
      runKey: uuidRunSequence("2026-12-24T12:00:00Z"),
    });
    writeSettings(studio.stateRoot, { "memes-folder": memesFolderId });
    const artifact = await makeMeme(studio, {
      ...madeUpConcept,
      name: "Beach umbrella meme",
    });
    const { yes } = await planPromoteMeme(studio, artifact);
    keep.seedReadableFile(
      memesFolderId,
      "Beach umbrella meme (2026-12-24).png",
      new TextEncoder().encode("different picture bytes"),
    );
    const refused = await studio.run(yes);
    expect(refused.causeCode).toBe("DOMAIN_KEEP_REFUSED");
    expect(refused.message).toContain(`artifact promote plan ${artifact}`);
    expect(keep.puts.length).toBe(0);
    expect(keep.readableUploads.length).toBe(0);
  });

  test("failure at folder look, upload refused, upload answer lost, and final record each recover cleanly to 1 Keep copy and 1 readable copy", async () => {
    const scenarios = [
      "folder-look",
      "upload-refused",
      "upload-answer-lost",
      "final-record",
    ] as const;

    for (let index = 0; index < scenarios.length; index += 1) {
      const scenario = scenarios[index];
      const keep = new FakeKeep({
        readableFolders: {
          [memesFolderId]: { name: "Memes", shared: false },
        },
      });
      const studio = skeleton({
        keep,
        timeZone: "UTC",
        runKey: uuidRunSequence("2026-12-24T12:00:00Z"),
      });
      writeSettings(studio.stateRoot, { "memes-folder": memesFolderId });
      const artifact = await makeMeme(studio, {
        ...madeUpConcept,
        name: `Recovery ${String(scenario)}`,
      });
      const { yes } = await planPromoteMeme(studio, artifact);

      if (scenario === "folder-look") {
        keep.failReadableLookOnceAfter = 1;
      } else if (scenario === "upload-refused") {
        keep.failReadableUploadOnce = true;
      } else if (scenario === "upload-answer-lost") {
        keep.loseReadableUploadReplyOnce = true;
      } else if (scenario === "final-record") {
        chmodSync(join(studio.stateRoot, "catalogue", "artifacts"), 0o500);
      }

      const first = await studio.run(yes);
      if (scenario === "final-record") {
        chmodSync(join(studio.stateRoot, "catalogue", "artifacts"), 0o700);
      }

      if (scenario === "folder-look" || scenario === "upload-refused") {
        expect(first.causeCode).not.toBe("SUCCESS_COMPLETED");
        expect(first.message).toContain("Keep copy is saved");
        expect(first.message).toContain("Preview");
        expect(keep.puts.length).toBe(1);
      } else if (scenario === "final-record") {
        expect(first.causeCode).not.toBe("SUCCESS_COMPLETED");
        expect(keep.puts.length).toBe(1);
        expect(keep.readableUploads.length).toBe(1);
      }

      if (first.causeCode !== "SUCCESS_COMPLETED") {
        const recovered = await studio.run(yes);
        expect(recovered.causeCode, recovered.message).toBe(
          "SUCCESS_COMPLETED",
        );
      }

      expect(keep.puts.length).toBe(1);
      expect(keep.readableUploads.length).toBe(1);
      expect(keep.readableFilesIn(memesFolderId).length).toBe(1);
    }
  });

  test("a search that lags behind the upload still ends in one readable copy, kept in one run", async () => {
    const keep = new FakeKeep({
      readableFolders: { [memesFolderId]: { name: "Memes", shared: false } },
    });
    keep.searchLags = true;
    const studio = skeleton({
      keep,
      runKey: uuidRunSequence("2026-12-24T12:00:00Z"),
    });
    writeSettings(studio.stateRoot, { "memes-folder": memesFolderId });
    const artifact = await makeMeme(studio, madeUpConcept);
    const { yes } = await planPromoteMeme(studio, artifact);
    const promoted = await studio.run(yes);
    expect(promoted.causeCode, promoted.message).toBe("SUCCESS_COMPLETED");
    expect(keep.readableFilesIn(memesFolderId).length).toBe(1);
  });

  test("an upload that cannot be found again leaves a Preview, and the same command finishes it", async () => {
    const keep = new FakeKeep({
      readableFolders: { [memesFolderId]: { name: "Memes", shared: false } },
    });
    keep.dropReadableUploadOnce = true;
    const studio = skeleton({
      keep,
      runKey: uuidRunSequence("2026-12-24T12:00:00Z"),
    });
    writeSettings(studio.stateRoot, { "memes-folder": memesFolderId });
    const artifact = await makeMeme(studio, madeUpConcept);
    const { yes } = await planPromoteMeme(studio, artifact);
    const first = await studio.run(yes);
    expect(first.causeCode).not.toBe("SUCCESS_COMPLETED");
    const second = await studio.run(yes);
    expect(second.causeCode, second.message).toBe("SUCCESS_COMPLETED");
    expect(keep.readableFilesIn(memesFolderId).length).toBe(1);
    expect(keep.puts.length).toBe(1);
  });

  test.each([
    "made-up' or trashed = true",
    "made-up folder 01",
    "a".repeat(129),
  ])(
    "a memes-folder that is not a Drive folder ID is refused: %s",
    async (folder) => {
      const studio = skeleton({
        runKey: uuidRunSequence("2026-12-24T12:00:00Z"),
      });
      const artifact = await makeMeme(studio, madeUpConcept);
      writeSettings(studio.stateRoot, { "memes-folder": folder });
      const refused = await studio.run([
        "artifact",
        "promote",
        "plan",
        artifact,
      ]);
      expect(refused.causeCode).toBe("DOMAIN_KEEP_REFUSED");
      expect(refused.message).toContain("is not a Drive folder ID");
    },
  );

  test("deleting or renaming the readable copy leaves keep check passing for the Keep copy", async () => {
    const keep = new FakeKeep({
      readableFolders: {
        [memesFolderId]: { name: "Memes", shared: false },
      },
    });
    const studio = skeleton({
      keep,
      timeZone: "UTC",
      runKey: uuidRunSequence("2026-12-24T12:00:00Z"),
    });
    writeSettings(studio.stateRoot, { "memes-folder": memesFolderId });
    const artifact = await makeMeme(studio, {
      ...madeUpConcept,
      name: "Beach umbrella meme",
    });
    const { yes } = await planPromoteMeme(studio, artifact);
    expect((await studio.run(yes)).causeCode).toBe("SUCCESS_COMPLETED");

    keep.deleteReadableFile(
      memesFolderId,
      "Beach umbrella meme (2026-12-24).png",
    );
    const checked = await studio.run(["keep", "check"]);
    expect(checked.causeCode, checked.message).toBe("SUCCESS_UNCHANGED");
    expect(checked.message).toContain("valid");
  });
});
