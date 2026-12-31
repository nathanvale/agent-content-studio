import { describe, expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  artifactJson,
  parseArtifact,
} from "../src/catalogue/artifact-record.ts";
import { Catalogue } from "../src/catalogue/catalogue.ts";
import { parseKept } from "../src/catalogue/kept-record.ts";
import { ArtifactKey } from "../src/artifact/rules.ts";
import { DriveKeep } from "../src/drive/keep.ts";
import { keepCopyFor, studioMarkOf } from "../src/keep/rules.ts";
import { fieldOf } from "../src/pack/rules.ts";
import { RecordedDrive, keepFolder } from "./support/fakes/drive.ts";
import { FakeKeep } from "./support/fakes/keep.ts";
import {
  completeHandInRun,
  handInFlags,
  makeHandInStudio,
  makePicture,
  planMeme,
  planPromoteMeme,
  promoteMeme,
  textIn,
  yesCommandIn,
} from "./support/meme.ts";
import { pictureProgramSetup } from "./support/picture-program-setup.ts";
import { makePreview, skeleton } from "./support/skeleton.ts";

type Write = RecordedDrive["write"];

function driveKeep(drive: RecordedDrive, write: Write = drive.write) {
  return new DriveKeep({
    folder: keepFolder,
    account: { ok: true, value: "made-up@example.com" },
    gog: drive.gog,
    write,
    stage: drive.stage,
  });
}

function madeUpCopy(madeBy?: "real" | "fake") {
  return keepCopyFor({
    kind: "audio-overview",
    artifact: "art-run-link",
    bytes: new TextEncoder().encode("made-up audio bytes"),
    sourceText: "# Made up\n",
    provenance: { sourceName: "made-up.md" },
    madeBy,
  });
}

function keptOf(stateRoot: string, rawKey: string) {
  const key = ArtifactKey.parse(rawKey);
  if (!key.ok) throw new Error(key.cause);
  const read = new Catalogue(join(stateRoot, "catalogue")).artifact(key.value);
  if (read.kind !== "found") throw new Error(`No record of ${rawKey}`);
  return read.value;
}

function fileLink(drive: RecordedDrive, name: string): string {
  const found = [...drive.entries.values()].filter(
    (entry) => entry.name === name,
  );
  expect(found.length).toBe(1);
  return `https://drive.google.com/file/d/${found[0]?.id ?? ""}/view`;
}

const audioPath = "data/audio.m4a";

describe("the link to a kept file", () => {
  test("Drive's link opens the kept file itself, by its fingerprint alone or with its saved place", async () => {
    const drive = new RecordedDrive();
    const keep = driveKeep(drive);
    const copy = madeUpCopy();
    const { place } = await keep.put(copy);
    const writes = drive.writes.length;
    const expected = {
      kind: "found",
      link: fileLink(drive, "audio.m4a"),
    } as const;
    const target = { contentHash: copy.contentHash, path: audioPath };
    expect([
      await keep.addressOf(target),
      await keep.addressOf({ ...target, place }),
    ]).toEqual([expected, expected]);
    expect(drive.writes.length).toBe(writes);
  });

  test("Drive's link has the form that gog recorded for the same file ID", async () => {
    const recorded = readFileSync(
      join(import.meta.dir, "fixtures/gog/0.48.1/drive.json"),
      "utf8",
    );
    const drive = new RecordedDrive();
    const contentHash = "a".repeat(64);
    const parent = "made-up-bag";
    drive.seedItem({
      id: parent,
      name: contentHash,
      parent: keepFolder,
      folder: true,
    });
    drive.seedItem({
      id: "made-up-id-09",
      name: "bagit.txt",
      parent,
      folder: false,
    });
    drive.seedItem({
      id: "made-up-manifest",
      name: "manifest-sha256.txt",
      parent,
      folder: false,
    });
    const answer = await driveKeep(drive).addressOf({
      contentHash,
      path: "bagit.txt",
    });
    expect(recorded).toContain(`${textIn(answer, "link")}?usp=drivesdk`);
  });

  test("a copy that is absent, unfinished, in the bin, or without one such file gets no link", async () => {
    const drive = new RecordedDrive();
    const keep = driveKeep(drive);
    const copy = madeUpCopy();
    const target = { contentHash: copy.contentHash, path: audioPath };
    const causes: string[] = [];
    const ask = async () => {
      const answer = await keep.addressOf(target);
      causes.push(answer.kind === "found" ? answer.link : answer.cause);
    };
    await ask();
    const { place } = await keep.put(copy);
    const entry = (name: string) => {
      const found = [...drive.entries.values()].find(
        (item) => item.name === name,
      );
      if (found === undefined) throw new Error(`No ${name}`);
      return found;
    };
    entry("manifest-sha256.txt").name = "manifest-sha256.txt.pending";
    const writes = drive.writes.length;
    await ask();
    expect(drive.writes.length).toBe(writes);
    entry("manifest-sha256.txt.pending").name = "manifest-sha256.txt";
    entry("audio.m4a").trashed = true;
    await ask();
    entry("audio.m4a").trashed = false;
    drive.seedItem({
      id: "made-up-second",
      name: "audio.m4a",
      parent: entry("data").id,
      folder: false,
    });
    await ask();
    entry("data").trashed = true;
    await ask();
    const bag = drive.entries.get(place);
    if (bag !== undefined) bag.trashed = true;
    await ask();
    expect(causes).toEqual([
      "Drive did not list the copy outside its bin",
      "Drive did not list a finished copy",
      `Drive did not list one ${audioPath} in the copy`,
      `Drive did not list one ${audioPath} in the copy`,
      "Drive did not list one folder data in the copy",
      "Drive did not list the copy outside its bin",
    ]);
  });

  test("a copy whose folder was renamed is found by its saved place, and an odd file ID is made safe", async () => {
    const drive = new RecordedDrive();
    const keep = driveKeep(drive);
    const contentHash = "b".repeat(64);
    const bag = "made-up-renamed-bag";
    const inBag = { parent: bag, folder: false };
    drive.seedItem({
      id: bag,
      name: "renamed by hand",
      parent: keepFolder,
      folder: true,
    });
    drive.seedItem({ ...inBag, id: "odd/id?", name: "bagit.txt" });
    drive.seedItem({ ...inBag, id: "manifest", name: "manifest-sha256.txt" });
    const target = { contentHash, path: "bagit.txt" };
    expect((await keep.addressOf(target)).kind).toBe("not-found");
    expect(await keep.addressOf({ ...target, place: bag })).toEqual({
      kind: "found",
      link: "https://drive.google.com/file/d/odd%2Fid%3F/view",
    });
  });

  test("a Drive that limits only the lookup leaves one saved copy, and never says to run the promote again", async () => {
    const drive = new RecordedDrive();
    let saved = false;
    const limited = new RecordedDrive({ rateLimited: true });
    const keep = new DriveKeep({
      folder: keepFolder,
      account: { ok: true, value: "made-up@example.com" },
      gog: (args) => (saved ? limited.gog(args) : drive.gog(args)),
      write: async (args) => {
        const answer = await drive.write(args);
        if (args.includes("rename")) saved = true;
        return answer;
      },
      stage: drive.stage,
    });
    const studio = skeleton({ keepPort: keep });
    try {
      const artifact = `art-${await makePicture(studio)}`;
      const { yes } = await planPromoteMeme(studio, artifact);
      const real = DriveKeep.prototype.find.bind(keep);
      keep.find = async (copy) => {
        const limitedNow = saved;
        saved = false;
        const found = await real(copy);
        saved = limitedNow;
        return found;
      };
      const promoted = await studio.run(yes);
      expect(promoted).toMatchObject({
        causeCode: "SUCCESS_COMPLETED",
        data: { stage: "final", link: null },
      });
      expect(promoted.message).toContain("The copy is saved, but");
      expect(promoted.message).toContain("rate limited");
      expect(promoted.message).not.toMatch(/run .* again/i);
      const writes = drive.writes.length;
      const again = await studio.run(yes);
      expect(again.causeCode).toBe("DOMAIN_IMAGE_FINAL");
      expect(drive.writes.length).toBe(writes);
      expect(fileLink(drive, "image.png")).toContain("/file/d/");
    } finally {
      rmSync(studio.home, { recursive: true });
    }
  });

  test("artifact promote ends with the link of a kept meme and of a kept audio overview", async () => {
    const drive = new RecordedDrive();
    const studio = skeleton({ keepPort: driveKeep(drive) });
    try {
      const meme = await promoteMeme(
        studio,
        `art-${await makePicture(studio)}`,
      );
      const image = fileLink(drive, "image.png");
      expect(meme.data).toMatchObject({ link: image });
      expect(meme.message).toContain(`Open it: ${image}`);
      const key = await makePreview(studio, "run-link-audio");
      const audio = await studio.run(["artifact", "promote", key]);
      expect(audio.data).toMatchObject({ link: fileLink(drive, "audio.m4a") });
    } finally {
      rmSync(studio.home, { recursive: true });
    }
  });

  test("a link that cannot be found leaves a completed promote completed, and says why", async () => {
    class NoAddressKeep extends FakeKeep {
      override addressOf(): Promise<never> {
        return Promise.reject(new Error("The Keep Port lost its connection."));
      }
    }
    const studio = skeleton({ keepPort: new NoAddressKeep() });
    try {
      const artifact = `art-${await makePicture(studio)}`;
      const promoted = await promoteMeme(studio, artifact);
      expect(promoted).toMatchObject({
        causeCode: "SUCCESS_COMPLETED",
        data: { stage: "final", link: null },
      });
      expect(promoted.message).toContain(
        "The copy is saved, but its link could not be found: The Keep Port lost its connection. Look for the folder ",
      );
      expect(keptOf(studio.stateRoot, artifact).kept).not.toBeNull();
    } finally {
      rmSync(studio.home, { recursive: true });
    }
  });
});

describe("a save that was cut off, over recorded Drive answers", () => {
  const failed = {
    kind: "exited",
    exitCode: 1,
    stdout: "",
    stderr: "dial tcp: lookup www.googleapis.com: no such host\n",
  } as const;

  async function cutOffAt(cut: number, reply: "never-sent" | "no-reply") {
    const drive = new RecordedDrive();
    let writes = 0;
    const keep = driveKeep(drive, async (args) => {
      writes += 1;
      if (writes !== cut) return drive.write(args);
      if (reply === "no-reply") await drive.write(args);
      return failed;
    });
    const studio = skeleton({ keepPort: keep });
    try {
      const artifact = `art-${await makePicture(studio)}`;
      const { yes } = await planPromoteMeme(studio, artifact);
      const first = await studio.run(yes);
      if (writes < cut) return null;
      const before = keptOf(studio.stateRoot, artifact);
      const again = await studio.run(yes);
      const { kept } = keptOf(studio.stateRoot, artifact);
      const files = [...drive.entries.values()].filter(({ folder }) => !folder);
      const bags = [...drive.entries.values()].filter(
        ({ parent }) => parent === keepFolder,
      );
      return {
        first: first.causeCode === "SUCCESS_COMPLETED",
        stageBetween: before.stage,
        again: again.causeCode,
        link: textIn(again.data, "link") === fileLink(drive, "image.png"),
        bags: bags.length,
        place: kept?.place === bags[0]?.id,
        repeated: files.length - new Set(files.map(({ name }) => name)).size,
      };
    } finally {
      rmSync(studio.home, { recursive: true });
    }
  }

  test.each(["never-sent", "no-reply"] as const)(
    "cut at every Drive write (%s), the next promote finishes the one copy and gives its link",
    async (reply) => {
      let cuts = 0;
      for (;;) {
        const found = await cutOffAt(cuts + 1, reply);
        if (found === null) break;
        cuts += 1;
        expect({ cut: cuts, ...found }).toEqual({
          cut: cuts,
          first: false,
          stageBetween: "preview",
          again: "SUCCESS_COMPLETED",
          link: true,
          bags: 1,
          place: true,
          repeated: 0,
        });
      }
      expect(cuts).toBe(8);
    },
  );
});

describe("the mark that says a real or a fake Studio made a copy", () => {
  test("the mark changes neither the files nor the fingerprint, so every earlier copy is still found", () => {
    const { madeBy, ...marked } = madeUpCopy("real");
    expect(madeBy).toBe("real");
    expect(marked).toEqual(madeUpCopy());
  });

  test("the released picture program is marked real, a fake is marked fake, and any other Studio is not marked", () => {
    const { studio, cleanup } = pictureProgramSetup();
    cleanup();
    expect(
      [
        studio.capabilities.studio,
        "fake-studio",
        "some-other-studio",
        null,
      ].map(studioMarkOf),
    ).toEqual(["real", "fake", undefined, undefined]);
  });

  test("a kept meme and a kept audio overview record their mark, and a handed-in picture records none", async () => {
    const studio = skeleton();
    const handIn = makeHandInStudio();
    try {
      const artifact = `art-${await makePicture(studio)}`;
      await promoteMeme(studio, artifact);
      const key = await makePreview(studio, "run-mark-audio");
      await studio.run(["artifact", "promote", key]);
      const planned = await planMeme(handIn, undefined, handInFlags);
      await completeHandInRun(
        handIn,
        yesCommandIn(planned.plan.data, "meme Plan"),
        join(handIn.stateRoot, "hand-in", `${planned.run}.png`),
        7,
      );
      await promoteMeme(handIn, `art-${planned.run}`);
      const handedIn = keptOf(handIn.stateRoot, `art-${planned.run}`).kept;
      expect(handedIn).not.toBeNull();
      expect([
        keptOf(studio.stateRoot, artifact).kept?.madeBy,
        keptOf(studio.stateRoot, key).kept?.madeBy,
        handedIn?.madeBy,
      ]).toEqual(["fake", "fake", undefined]);
    } finally {
      rmSync(studio.home, { recursive: true });
      rmSync(handIn.home, { recursive: true });
    }
  });

  test("a mark that is not real or fake makes the record unreadable, never a guess", () => {
    const base = { name: "art-1", contentHash: "a".repeat(64) };
    expect([
      parseKept({ ...base, madeBy: "real" }),
      parseKept({ ...base, madeBy: "pretend" }),
      parseKept({ ...base, madeBy: null }),
    ]).toEqual([{ ...base, madeBy: "real" }, undefined, undefined]);
  });
});

describe("records written before the mark existed", () => {
  const recorded: unknown = JSON.parse(
    readFileSync(
      join(import.meta.dir, "fixtures/keep-records/before-studio-mark.json"),
      "utf8",
    ),
  );

  test.each(["audio", "meme"])(
    "the recorded %s record is read, and written back, without one changed field",
    (name) => {
      const raw = fieldOf(recorded, name);
      const read = parseArtifact(raw);
      if (read === undefined) throw new Error(`The ${name} record is refused`);
      expect(artifactJson(read)).toEqual(raw);
      expect(read.kept?.madeBy).toBeUndefined();
    },
  );

  test("keep record saves a place and keeps the mark that the record already had, or its absence", async () => {
    const drive = new RecordedDrive();
    const studio = skeleton({ keepPort: driveKeep(drive) });
    try {
      const catalogue = new Catalogue(join(studio.stateRoot, "catalogue"));
      const seen: unknown[] = [];
      const artifact = `art-${await makePicture(studio)}`;
      await promoteMeme(studio, artifact);
      const final = keptOf(studio.stateRoot, artifact);
      if (final.kept === null) throw new Error("Expected a Keep copy");
      const { name, contentHash, place } = final.kept;
      for (const kept of [
        { name, contentHash },
        { name, contentHash, madeBy: "real" as const },
      ]) {
        await catalogue.writeArtifact({ ...final, kept });
        const checked = await studio.run(["keep", "check"]);
        const saved = await studio.run(
          yesCommandIn(checked.data, "keep check"),
        );
        expect(saved.causeCode, saved.message).toBe("SUCCESS_COMPLETED");
        seen.push(keptOf(studio.stateRoot, artifact).kept);
      }
      expect(seen).toEqual([
        { name, contentHash, place },
        { name, contentHash, place, madeBy: "real" },
      ]);
    } finally {
      rmSync(studio.home, { recursive: true });
    }
  });
});
