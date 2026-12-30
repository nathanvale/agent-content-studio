import { describe, expect, test } from "bun:test";
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { ArtifactKey, RunKey } from "../src/artifact/rules.ts";
import { Catalogue } from "../src/catalogue/catalogue.ts";
import { DriveKeep } from "../src/drive/keep.ts";
import { PictureProgramStudio } from "../src/image-studio/image-studio.ts";
import { FakeCredentials } from "./support/fakes/credentials.ts";
import { keepFolder, RecordedDrive } from "./support/fakes/drive.ts";
import { FakeKeep } from "./support/fakes/keep.ts";
import {
  addReaction,
  makeApprovedMeme,
  planRemove,
  snapshotTree,
} from "./support/meme-remove.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

type Write = ConstructorParameters<typeof DriveKeep>[0]["write"];

const contentHash = "a".repeat(64);
const copyPlace = "made-up-copy-1";
const target = { contentHash, place: copyPlace, keepFolder };

function driveWithCopy(trashed = false): RecordedDrive {
  const drive = new RecordedDrive();
  drive.seedItem({
    id: copyPlace,
    name: contentHash,
    parent: keepFolder,
    folder: true,
    trashed,
  });
  return drive;
}

function keepOver(drive: RecordedDrive, write: Write = drive.write) {
  return new DriveKeep({
    folder: keepFolder,
    account: { ok: true, value: "made-up@example.com" },
    gog: drive.gog,
    write,
    stage: drive.stage,
  });
}

const okWithNoEffect: Write = () =>
  Promise.resolve({ kind: "exited", exitCode: 0, stdout: "{}", stderr: "" });

const troubles: readonly {
  readonly name: string;
  readonly write: Write;
  readonly cause: string;
}[] = [
  {
    name: "says yes but moves nothing",
    write: okWithNoEffect,
    cause: "still not in Drive's bin",
  },
  {
    name: "is signed out",
    write: new RecordedDrive({ signedOut: true }).write,
    cause: "not signed in",
  },
  {
    name: "is rate limited",
    write: new RecordedDrive({ rateLimited: true }).write,
    cause: "rate limited",
  },
  {
    name: "cannot reach Google",
    write: new RecordedDrive({ offline: true }).write,
    cause: "could not move the copy to Drive's bin",
  },
];

describe("Drive never claims a move it cannot see", () => {
  for (const { name, write, cause } of troubles)
    test(`when gog ${name}, the copy stays and the repair names meme remove`, async () => {
      const drive = driveWithCopy();
      const answer = await keepOver(drive, write).bin(target);
      if (answer.kind !== "refused") throw new Error(`Got ${answer.kind}`);
      expect(answer.cause).toContain(cause);
      expect(answer.repair).toContain("meme remove command");
      expect(drive.entries.get(copyPlace)?.trashed).not.toBe(true);
    });

  test("a move whose answer was lost is still seen as moved", async () => {
    const drive = driveWithCopy();
    const answer = await keepOver(drive, async (args) => {
      await drive.write(args);
      return new RecordedDrive({ rateLimited: true }).write(args);
    }).bin(target);
    expect(answer).toEqual({ kind: "moved", place: copyPlace });
  });

  test("a look-up that fails moves nothing", async () => {
    const drive = new RecordedDrive({ rateLimited: true });
    const answer = await keepOver(drive).bin(target);
    expect(answer.kind).toBe("refused");
    expect(drive.written).toEqual([]);
  });

  test("with no saved place, one copy already in the bin is found by its name and two are refused", async () => {
    const drive = driveWithCopy(true);
    const unplaced = { contentHash, keepFolder };
    expect(await keepOver(drive).bin(unplaced)).toEqual({
      kind: "in-bin",
      place: copyPlace,
    });
    drive.seedItem({
      id: "made-up-copy-2",
      name: contentHash,
      parent: keepFolder,
      folder: true,
      trashed: true,
    });
    const two = await keepOver(drive).bin(unplaced);
    expect(two.kind).toBe("refused");
    expect(drive.written).toEqual([]);
  });
});

class KeepWithReadyStep extends FakeKeep {
  beforeReady: (() => Promise<void>) | undefined;
  override async ready() {
    await this.beforeReady?.();
    return super.ready();
  }
}

const lateChanges: readonly {
  readonly name: string;
  readonly change: (catalogue: Catalogue, run: string) => Promise<void>;
}[] = [
  {
    name: "a new try appears",
    change: async (catalogue, run) => {
      const found = catalogue.run(runKey(run));
      if (found.kind !== "found") throw new Error("The Run record is missing.");
      await catalogue.writeRun({
        ...found.value,
        run: runKey(`${run}-try-2`),
      });
    },
  },
  {
    name: "the picture is replaced",
    change: async (catalogue, run) => {
      const found = catalogue.artifact(ArtifactKey.forRun(runKey(run)));
      if (found.kind !== "found" || found.value.kind !== "meme-image")
        throw new Error("The Artifact record is missing.");
      await catalogue.writeArtifact({
        ...found.value,
        imageSha256: "b".repeat(64),
      });
    },
  },
];

function runKey(text: string): RunKey {
  const parsed = RunKey.parse(text);
  if (!parsed.ok) throw new Error(parsed.cause);
  return parsed.value;
}

describe("meme remove when a step is refused or breaks", () => {
  for (const { name, change } of lateChanges)
    test(`when ${name} after the first check, nothing is removed and a fresh yes is asked for`, async () => {
      const keep = new KeepWithReadyStep();
      const studio = skeleton({ keep });
      const meme = await makeApprovedMeme(studio);
      const planned = await planRemove(studio, meme.run);
      const catalogue = new Catalogue(join(studio.stateRoot, "catalogue"));
      let changed: ReadonlyMap<string, string> | undefined;
      keep.beforeReady = async () => {
        await change(catalogue, meme.run);
        changed = snapshotTree(catalogue.root);
      };
      const refused = await studio.run(planned.yes);
      expect(refused.causeCode, refused.message).toBe("DOMAIN_YES_MISMATCH");
      expect(refused.message).toContain("meme remove plan");
      expect(changed).toBeDefined();
      expect(snapshotTree(catalogue.root)).toEqual(changed ?? new Map());
      rmSync(studio.home, { recursive: true, force: true });
    });

  test("when a step breaks part way, the answer gives the command that finishes it", async () => {
    const keep = new FakeKeep();
    const studio = skeleton({ keep });
    const meme = await makeApprovedMeme(studio);
    const planned = await planRemove(studio, meme.run);
    keep.onBin = () => {
      throw new Error("Made-up breakage");
    };
    const broken = await studio.run(planned.yes);
    expect(broken.causeCode, broken.message).toBe("DOMAIN_CHANGE_UNCONFIRMED");
    expect(broken.message).toContain("Made-up breakage");
    expect(broken.message).toContain(`Finish with: ${planned.yes.join(" ")}`);
    keep.onBin = undefined;
    const done = await studio.run(planned.yes);
    expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
    rmSync(studio.home, { recursive: true, force: true });
  });

  test("a half-written Reaction of this meme leaves, and another meme's stays", async () => {
    const privateFolder = testFolder("remove-half-written-");
    const studio = skeleton({ privateFolder });
    const meme = await makeApprovedMeme(studio);
    await addReaction(studio, meme.run, [
      "--from",
      "recipient",
      "--as",
      "loved",
    ]);
    const folder = join(privateFolder, "reactions");
    const other = `.${meme.artifact}-b.recipient.json.tmp-1`;
    writeFileSync(join(folder, `.${meme.artifact}.recipient.json.tmp-1`), "{");
    writeFileSync(join(folder, other), "{");
    const planned = await planRemove(studio, meme.run);
    const done = await studio.run(planned.yes);
    expect(done.causeCode, done.message).toBe("SUCCESS_COMPLETED");
    expect(readdirSync(folder)).toEqual([other]);
    rmSync(studio.home, { recursive: true, force: true });
    rmSync(privateFolder, { recursive: true, force: true });
  });

  test("a link inside the image Studio's Run folder is refused, and what it points to stays", async () => {
    const picturesFolder = testFolder("remove-linked-");
    const outside = testFolder("remove-linked-outside-");
    const precious = join(outside, "precious.png");
    writeFileSync(precious, "made-up precious bytes");
    const run = runKey("run-linked");
    mkdirSync(join(picturesFolder, run.text));
    const link = join(picturesFolder, run.text, "ref-4.png");
    symlinkSync(precious, link);
    const studio = new PictureProgramStudio({
      picturesFolder,
      credentials: new FakeCredentials(new Map()),
      program: "/bin/false",
      credential: "unused",
      now: () => 0,
    });
    const answer = await studio.remove(run);
    expect(answer).toMatchObject({ kind: "refused", path: link });
    expect(readFileSync(precious, "utf8")).toBe("made-up precious bytes");
    rmSync(picturesFolder, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });
});
