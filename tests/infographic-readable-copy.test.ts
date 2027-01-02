import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { uuidFrom } from "../src/commands/uuid.ts";
import { readableYesSha256 } from "../src/keep/readable/rules.ts";
import {
  FakeNoteInfographicStudio,
  FakeOutlineInfographicStudio,
} from "./support/fakes/infographic-studio.ts";
import { FakeKeep } from "./support/fakes/keep.ts";
import {
  description,
  keyMessage,
  madeUpOutline,
  noteText,
} from "./support/infographic.ts";
import {
  fieldIn,
  setTestSpendingCap,
  stringListIn,
  textIn,
} from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";

const infographicsFolderId = "made-up-infographics-folder-01";
const otherInfographicsFolderId = "made-up-infographics-folder-02";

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

type StudioKind = "note" | "outline";

function makeInfographicStudio(
  studioKind: StudioKind,
  options: {
    readonly keep?: FakeKeep;
    readonly timeZone?: string;
    readonly initialNow?: number;
    readonly runKey?: () => string;
    readonly note?: string;
  } = {},
) {
  const infographicStudio =
    studioKind === "note"
      ? new FakeNoteInfographicStudio()
      : new FakeOutlineInfographicStudio();
  const { note, ...skeletonOptions } = options;
  const cli = skeleton({
    ...skeletonOptions,
    infographicStudio,
  });
  writeFileSync(join(cli.home, "tides.md"), note ?? noteText);
  writeFileSync(join(cli.home, "outline.json"), JSON.stringify(madeUpOutline));
  return cli;
}

async function makePreviewInfographic(
  studio: ReturnType<typeof skeleton>,
  studioKind: StudioKind,
): Promise<string> {
  if (studioKind === "outline") await setTestSpendingCap(studio.stateRoot);
  const planCommand =
    studioKind === "note"
      ? [
          "infographic",
          "make",
          "plan",
          "--source",
          "tides.md",
          "--key-message",
          keyMessage,
        ]
      : [
          "infographic",
          "make",
          "plan",
          "--source",
          "tides.md",
          "--outline",
          "outline.json",
        ];
  const planned = await studio.run(planCommand);
  expect(planned.causeCode, planned.message).toBe("SUCCESS_UNCHANGED");
  const yes = stringListIn(planned.data, "yesCommand");
  const run = textIn(planned.data, "run");
  const made = await studio.run(yes);
  expect(made.causeCode, made.message).toBe("SUCCESS_COMPLETED");
  return `art-${run}`;
}

async function planPromote(
  studio: ReturnType<typeof skeleton>,
  artifact: string,
  words: string = description,
) {
  const plan = await studio.run([
    "artifact",
    "promote",
    "plan",
    artifact,
    "--description",
    words,
  ]);
  expect(plan.causeCode, plan.message).toBe("SUCCESS_UNCHANGED");
  return {
    plan,
    fingerprint: textIn(plan.data, "fingerprint"),
    yes: stringListIn(plan.data, "yesCommand"),
  };
}

describe.each(["note", "outline"] as const)(
  "infographic readable copy (%s Studio)",
  (studioKind) => {
    test("without infographics-folder, Plan explains no readable copy will be made and Promote message stays as today", async () => {
      const keep = new FakeKeep();
      const studio = makeInfographicStudio(studioKind, {
        keep,
        runKey: uuidRunSequence("2026-12-24T01:00:00Z"),
      });
      const artifact = await makePreviewInfographic(studio, studioKind);
      const { plan, fingerprint, yes } = await planPromote(studio, artifact);
      expect(plan.message).toContain(
        "No readable copy will be made, because the infographics-folder Setting is not set.",
      );
      expect(plan.message.toLowerCase()).not.toContain("meme");
      expect(textIn(plan.data, "readableCopyNote")).toContain(
        "infographics-folder",
      );
      expect(textIn(plan.data, "readableCopyNote").toLowerCase()).not.toContain(
        "meme",
      );
      expect(yes).toEqual([
        "artifact",
        "promote",
        artifact,
        "--yes",
        fingerprint,
        "--description",
        description,
      ]);

      const promoted = await studio.run(yes);
      expect(promoted.causeCode, promoted.message).toBe("SUCCESS_COMPLETED");
      expect(fieldIn(promoted.data, "readableCopy")).toBeUndefined();
      expect(promoted.message).toMatch(
        /^Infographic "Low tide .*"\. Picture: https:\/\/keep\.example\/.*\/data\/image\.png\. It is final, and your Keep folder holds its copy\. There is nothing more to do\.$/,
      );
      expect(keep.puts.length).toBe(1);
      expect(keep.readableUploads.length).toBe(0);
    });

    test("infographics-folder equal to keep-folder or malformed is refused in Plan, and same as memes-folder is allowed", async () => {
      const keep = new FakeKeep({
        readableFolders: {
          [infographicsFolderId]: { name: "Shared Visuals", shared: false },
        },
      });
      const studio = makeInfographicStudio(studioKind, {
        keep,
        timeZone: "UTC",
        runKey: uuidRunSequence("2026-12-24T01:00:00Z"),
      });
      const artifact = await makePreviewInfographic(studio, studioKind);

      writeSettings(studio.stateRoot, {
        "infographics-folder": keep.keepFolder,
      });
      const sameAsKeep = await studio.run([
        "artifact",
        "promote",
        "plan",
        artifact,
        "--description",
        description,
      ]);
      expect(sameAsKeep.causeCode).toBe("DOMAIN_KEEP_REFUSED");
      expect(sameAsKeep.message).toContain("infographics-folder");
      expect(sameAsKeep.message).toContain("keep-folder");
      expect(sameAsKeep.message.toLowerCase()).not.toContain("meme");

      writeSettings(studio.stateRoot, { "infographics-folder": "bad" });
      const malformed = await studio.run([
        "artifact",
        "promote",
        "plan",
        artifact,
        "--description",
        description,
      ]);
      expect(malformed.causeCode).toBe("DOMAIN_KEEP_REFUSED");
      expect(malformed.message).toContain("infographics-folder");
      expect(malformed.message.toLowerCase()).not.toContain("meme");

      writeSettings(studio.stateRoot, {
        "memes-folder": infographicsFolderId,
        "infographics-folder": infographicsFolderId,
      });
      const sameAsMemes = await planPromote(studio, artifact);
      expect(sameAsMemes.plan.message).toContain(
        "Tides infographic (2026-12-24).png",
      );
      expect(sameAsMemes.plan.message).toContain("Shared Visuals");
    });

    test("time zone, shared folder warning, kept message links in order, and asking again when final", async () => {
      const keep = new FakeKeep({
        readableFolders: {
          [infographicsFolderId]: { name: "Tide Charts", shared: true },
        },
      });
      const studio = makeInfographicStudio(studioKind, {
        keep,
        timeZone: "Australia/Melbourne",
        initialNow: Date.parse("2026-12-23T23:30:00Z"),
        runKey: uuidRunSequence("2026-12-23T23:30:00Z"),
      });
      writeSettings(studio.stateRoot, {
        "infographics-folder": infographicsFolderId,
      });
      const artifact = await makePreviewInfographic(studio, studioKind);
      const { plan, yes, fingerprint } = await planPromote(studio, artifact);
      expect(plan.message).toContain("Tides infographic (2026-12-24).png");
      expect(plan.message).toContain("Tide Charts");
      expect(plan.message).toContain("Other people can see this folder.");
      expect(plan.data).toMatchObject({
        readableCopy: {
          fileName: "Tides infographic (2026-12-24).png",
          folder: infographicsFolderId,
          folderName: "Tide Charts",
          shared: true,
        },
      });
      const expectedYes = readableYesSha256({
        contentHash: fingerprint,
        folder: infographicsFolderId,
        fileName: "Tides infographic (2026-12-24).png",
      });
      expect(yes).toEqual([
        "artifact",
        "promote",
        artifact,
        "--yes",
        expectedYes,
        "--description",
        description,
      ]);

      studio.setNow(Date.parse("2026-12-28T05:00:00Z"));
      const settingsNamed: (string | undefined)[] = [];
      const look = keep.lookReadable.bind(keep);
      const put = keep.putReadable.bind(keep);
      keep.lookReadable = (target) => {
        settingsNamed.push(target.setting);
        return look(target);
      };
      keep.putReadable = (target) => {
        settingsNamed.push(target.setting);
        return put(target);
      };
      const promoted = await studio.run(yes);
      expect([...new Set(settingsNamed)]).toEqual(["infographics-folder"]);
      expect(promoted.causeCode, promoted.message).toBe("SUCCESS_COMPLETED");
      const readableLink = textIn(promoted.data, "readableCopy", "link");
      const sealedLink = textIn(promoted.data, "link");
      expect(textIn(promoted.data, "readableCopy", "name")).toBe(
        "Tides infographic (2026-12-24).png",
      );
      expect(promoted.message).toStartWith(
        `Infographic ${JSON.stringify(keyMessage)}.`,
      );
      expect(promoted.message).toContain("There is nothing more to do.");
      expect(promoted.message.indexOf(readableLink)).toBeGreaterThan(-1);
      expect(promoted.message.indexOf(sealedLink)).toBeGreaterThan(
        promoted.message.indexOf(readableLink),
      );
      expect(promoted.message.toLowerCase()).not.toContain("meme");
      expect(keep.puts.length).toBe(1);
      expect(keep.readableUploads.length).toBe(1);

      const again = await studio.run(yes);
      expect(again.causeCode).toBe("DOMAIN_INFOGRAPHIC_FINAL");
      expect(again.message).toContain(sealedLink);
      expect(keep.puts.length).toBe(1);
      expect(keep.readableUploads.length).toBe(1);
    });

    test("a yes from before infographics-folder was set, or for another folder, is refused and nothing is written", async () => {
      const keep = new FakeKeep({
        readableFolders: {
          [infographicsFolderId]: { name: "Charts A", shared: false },
          [otherInfographicsFolderId]: { name: "Charts B", shared: false },
        },
      });
      const studio = makeInfographicStudio(studioKind, {
        keep,
        timeZone: "UTC",
        runKey: uuidRunSequence("2026-12-24T12:00:00Z"),
      });
      const artifact = await makePreviewInfographic(studio, studioKind);
      const beforeFolder = await planPromote(studio, artifact);

      writeSettings(studio.stateRoot, {
        "infographics-folder": infographicsFolderId,
      });
      const stale = await studio.run(beforeFolder.yes);
      expect(stale.causeCode).toBe("DOMAIN_YES_MISMATCH");
      expect(stale.message).toContain("infographics-folder");
      expect(stale.message.toLowerCase()).not.toContain("meme");
      expect(keep.puts.length).toBe(0);
      expect(keep.readableUploads.length).toBe(0);

      const forFolderA = await planPromote(studio, artifact);
      writeSettings(studio.stateRoot, {
        "infographics-folder": otherInfographicsFolderId,
      });
      const wrongFolder = await studio.run(forFolderA.yes);
      expect(wrongFolder.causeCode).toBe("DOMAIN_YES_MISMATCH");
      expect(wrongFolder.message).toContain("infographics-folder");
      expect(wrongFolder.message.toLowerCase()).not.toContain("meme");
      expect(keep.puts.length).toBe(0);
      expect(keep.readableUploads.length).toBe(0);
    });

    test("failure at folder look, upload refused, upload answer lost, and final record each recover to 1 Keep copy and 1 readable copy", async () => {
      const scenarios = [
        "folder-look",
        "upload-refused",
        "upload-answer-lost",
        "final-record",
      ] as const;

      for (const scenario of scenarios) {
        const keep = new FakeKeep({
          readableFolders: {
            [infographicsFolderId]: { name: "Charts", shared: false },
          },
        });
        const studio = makeInfographicStudio(studioKind, {
          keep,
          timeZone: "UTC",
          runKey: uuidRunSequence("2026-12-24T12:00:00Z"),
        });
        writeSettings(studio.stateRoot, {
          "infographics-folder": infographicsFolderId,
        });
        const artifact = await makePreviewInfographic(studio, studioKind);
        const { yes } = await planPromote(studio, artifact);

        if (scenario === "folder-look") {
          keep.failReadableLookOnceAfter = 1;
        } else if (scenario === "upload-refused") {
          keep.failReadableUploadOnce = true;
        } else if (scenario === "upload-answer-lost") {
          keep.loseReadableUploadReplyOnce = true;
        } else if (scenario === "final-record") {
          const originalPutReadable = keep.putReadable.bind(keep);
          keep.putReadable = async (target) => {
            const answer = await originalPutReadable(target);
            chmodSync(join(studio.stateRoot, "catalogue", "artifacts"), 0o500);
            return answer;
          };
        }

        const first = await studio.run(yes);
        if (scenario === "final-record") {
          chmodSync(join(studio.stateRoot, "catalogue", "artifacts"), 0o700);
        }

        if (scenario === "folder-look" || scenario === "upload-refused") {
          expect(first.causeCode).not.toBe("SUCCESS_COMPLETED");
          expect(first.message).toContain("Keep copy is saved");
          expect(first.message).toContain("Preview");
          expect(first.message).toContain(
            "the same artifact promote command, with the same yes and written description",
          );
          expect(first.message.toLowerCase()).not.toContain("meme");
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
        expect(keep.readableFilesIn(infographicsFolderId).length).toBe(1);
      }
    });
  },
);

describe("infographic readable copy v2 to v20 and missing folder refusal", () => {
  test("v2 is picked when v1 is taken, v20 limit refuses without saying meme or Concept, and missing folder names infographics-folder", async () => {
    const keep = new FakeKeep({
      readableFolders: {
        [infographicsFolderId]: { name: "Charts", shared: false },
      },
    });
    const studio = makeInfographicStudio("note", {
      keep,
      timeZone: "UTC",
      runKey: uuidRunSequence("2026-12-24T10:00:00Z"),
    });
    writeSettings(studio.stateRoot, {
      "infographics-folder": infographicsFolderId,
    });

    keep.seedReadableFile(
      infographicsFolderId,
      "Tides infographic (2026-12-24).png",
      new TextEncoder().encode("other-picture-1"),
    );
    const artifact = await makePreviewInfographic(studio, "note");
    const plannedV2 = await planPromote(studio, artifact);
    expect(plannedV2.plan.message).toContain(
      "Tides infographic v2 (2026-12-24).png",
    );

    for (let version = 2; version <= 20; version += 1) {
      keep.seedReadableFile(
        infographicsFolderId,
        `Tides infographic v${String(version)} (2026-12-24).png`,
        new TextEncoder().encode(`other-picture-${String(version)}`),
      );
    }
    const full = await studio.run([
      "artifact",
      "promote",
      "plan",
      artifact,
      "--description",
      description,
    ]);
    expect(full.causeCode).toBe("DOMAIN_KEEP_REFUSED");
    expect(full.message).toContain("v20");
    expect(full.message.toLowerCase()).not.toContain("meme");
    expect(full.message).not.toContain("Concept");

    writeSettings(studio.stateRoot, {
      "infographics-folder": "made-up-missing-folder-99",
    });
    const missing = await studio.run([
      "artifact",
      "promote",
      "plan",
      artifact,
      "--description",
      description,
    ]);
    expect(missing.causeCode).toBe("DOMAIN_KEEP_REFUSED");
    expect(missing.message).toContain("infographics-folder");
    expect(missing.message.toLowerCase()).not.toContain("meme");
  });
});
