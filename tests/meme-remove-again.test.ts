import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  cpSync,
  existsSync,
  readFileSync,
  rmSync,
  unlinkSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { RunKey } from "../src/artifact/rules.ts";
import { Catalogue } from "../src/catalogue/catalogue.ts";
import { leftRunRecordOf } from "../src/catalogue/remove.ts";
import { FakeImageStudio } from "./support/fakes/image-studio.ts";
import { FakeKeep } from "./support/fakes/keep.ts";
import {
  addReaction,
  addUnfinishedCopy,
  makeApprovedMeme,
  planRemove,
  scanTreeForMarkers,
} from "./support/meme-remove.ts";
import {
  listIn,
  madeUpConcept,
  planMeme,
  stringListIn,
  textIn,
} from "./support/meme.ts";
import { skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

const caption = "Resume crab caption";
const scene = "Resume crab scene";
const reactionWords = "Resume crab words";

async function makeTwoTries() {
  const privateFolder = testFolder("remove-resume-");
  const keep = new FakeKeep();
  const imageStudio = new FakeImageStudio();
  const studio = skeleton({ privateFolder, imageStudio, keep });
  const concept = { ...madeUpConcept, caption, scene };
  const first = await makeApprovedMeme(studio, { concept });
  const planned = await planMeme(studio, concept, ["--try-again", first.run]);
  const made = await studio.run(planned.yes);
  expect(made.causeCode, made.message).toBe("SUCCESS_COMPLETED");
  const root = join(studio.stateRoot, "catalogue");
  const catalogue = new Catalogue(root);
  const second = RunKey.parse(planned.run);
  if (!second.ok) throw new Error(second.cause);
  const unfinished = await addUnfinishedCopy(catalogue, keep, second.value);
  await addReaction(studio, first.run, [
    "--from",
    "recipient",
    "--as",
    "loved",
    "--words",
    reactionWords,
  ]);
  await addReaction(studio, first.run, ["--running-gag", "on"]);
  return {
    studio,
    privateFolder,
    keep,
    imageStudio,
    root,
    catalogue,
    unfinished,
    runs: [first.run, planned.run] as const,
  };
}

type TwoTries = Awaited<ReturnType<typeof makeTwoTries>>;

type Stop = {
  readonly place: string;
  readonly studioStays: boolean;
  readonly block: (given: TwoTries) => void;
  readonly clear: (given: TwoTries) => void;
};

function lockedFolder(
  place: string,
  studioStays: boolean,
  folderOf: (given: TwoTries) => string,
): Stop {
  return {
    place,
    studioStays,
    block: (given) => {
      chmodSync(folderOf(given), 0o500);
    },
    clear: (given) => {
      chmodSync(folderOf(given), 0o700);
    },
  };
}

const problem = { cause: "Made-up trouble", repair: "Wait a minute." };

const stops: readonly Stop[] = [
  {
    place: "Drive",
    studioStays: true,
    block: ({ keep }) => {
      keep.binRefusal = problem;
    },
    clear: ({ keep }) => {
      keep.binRefusal = null;
    },
  },
  lockedFolder("Reactions", true, ({ privateFolder }) =>
    join(privateFolder, "reactions"),
  ),
  {
    place: "the image Studio",
    studioStays: true,
    block: ({ imageStudio }) => {
      imageStudio.removeAnswer = {
        kind: "refused",
        path: "made-up-path",
        ...problem,
      };
    },
    clear: ({ imageStudio }) => {
      imageStudio.removeAnswer = undefined;
    },
  },
  lockedFolder("a Concept file", false, ({ root }) => join(root, "concepts")),
  lockedFolder("the Artifact records", false, ({ root }) =>
    join(root, "artifacts"),
  ),
  {
    place: "the Run records",
    studioStays: false,
    block: ({ imageStudio, root }) => {
      imageStudio.onRemove = () => {
        chmodSync(join(root, "runs"), 0o500);
      };
    },
    clear: ({ imageStudio, root }) => {
      imageStudio.onRemove = undefined;
      chmodSync(join(root, "runs"), 0o700);
    },
  },
];

async function expectHalfRemoved(
  { studio, runs }: TwoTries,
  yes: readonly string[],
): Promise<void> {
  const finish = yes.join(" ");
  const looked = await studio.run(["meme", "look", runs[1]]);
  expect(looked.causeCode, looked.message).toBe("SUCCESS_UNCHANGED");
  expect(looked.message).toContain(
    `is being removed. Finish it with: ${finish}`,
  );
  const again = await planRemove(studio, runs[0]);
  expect(again.yes).toEqual([...yes]);
  const report = await studio.run(["state", "report"]);
  expect(Reflect.get(Object(report.data), "unreadable")).toEqual([]);
  const reaction = await studio.run([
    "meme",
    "reaction",
    "plan",
    runs[1],
    "--from",
    "recipient",
    "--as",
    "loved",
  ]);
  expect(reaction.outcome).toBe("refused");
  expect(reaction.message).toContain(finish);
}

function privateFactsOf({ catalogue, keep, runs, unfinished }: TwoTries) {
  const facts = runs.flatMap((text) => {
    const run = RunKey.parse(text);
    if (!run.ok) throw new Error(run.cause);
    const record = catalogue.run(run.value);
    if (record.kind !== "found" || record.value.kind !== "active")
      throw new Error(`Run ${text} is not active.`);
    return [record.value.requestSha256];
  });
  return [
    caption,
    scene,
    reactionWords,
    ...facts,
    unfinished,
    ...keep.puts.map((copy) => copy.contentHash),
    ...keep.puts.map((copy) => `fake-place-${copy.contentHash.slice(0, 12)}`),
  ];
}

async function expectOnlyMarkersLeft(
  given: TwoTries,
  facts: readonly string[],
): Promise<void> {
  const { studio, privateFolder, root, runs } = given;
  expect(scanTreeForMarkers([studio.stateRoot, privateFolder], facts)).toEqual(
    [],
  );
  for (const run of runs) {
    const saved: unknown = JSON.parse(
      readFileSync(join(root, "runs", `${run}.json`), "utf8"),
    );
    expect(
      typeof saved === "object" && saved !== null
        ? Object.keys(saved).toSorted()
        : saved,
    ).toEqual(["askedBy", "deleted", "run", "spending"]);
  }
  const looked = await studio.run(["meme", "look", runs[0]]);
  expect(looked.message).toContain("was removed");
}

function clearFolders({ studio, privateFolder }: TwoTries): void {
  rmSync(studio.home, { recursive: true, force: true });
  rmSync(privateFolder, { recursive: true, force: true });
}

function copyDisk({ studio, privateFolder }: TwoTries) {
  const copy = testFolder("remove-stopped-");
  const folders = [
    { live: studio.stateRoot, saved: join(copy, "state") },
    { live: privateFolder, saved: join(copy, "private") },
  ];
  for (const { live, saved } of folders)
    cpSync(live, saved, {
      recursive: true,
      filter: (path) => !path.endsWith("spending.lock"),
    });
  return {
    restore: () => {
      for (const { live, saved } of folders) {
        rmSync(live, { recursive: true, force: true });
        cpSync(saved, live, { recursive: true });
      }
    },
    clear: () => {
      rmSync(copy, { recursive: true, force: true });
    },
  };
}

function plannedPathsOf(data: unknown): readonly string[] {
  return listIn(data, "tries").flatMap((entry) => [
    ...stringListIn(entry, "reactions"),
    ...stringListIn(entry, "userState"),
    textIn(entry, "artifactRecord"),
    textIn(entry, "runRecord"),
  ]);
}

function expectStopNames(message: string, planned: readonly string[]): void {
  const [before = "", left = ""] = message.split(" Left: ");
  const removed = before.split(" Removed: ")[1] ?? "";
  for (const path of planned) {
    const isThere = existsSync(path);
    expect({ path, left: left.includes(path) }).toEqual({
      path,
      left: isThere,
    });
    if (isThere) expect(removed).not.toContain(path);
  }
}

function pathsRemovedIn(data: unknown): readonly string[] {
  const removed: unknown = Reflect.get(Object(data), "removed");
  if (!Array.isArray(removed)) throw new Error("No removed list");
  return removed.map((item: unknown) =>
    String(Reflect.get(Object(item), "path")),
  );
}

describe("meme remove picks up where it stopped (promise 6)", () => {
  for (const stop of stops)
    test(`when ${stop.place} cannot be cleared, the marker guards the meme and the same command finishes it`, async () => {
      const given = await makeTwoTries();
      const { studio } = given;
      const facts = privateFactsOf(given);
      const spending = await studio.run(["spending", "show"]);
      const planned = await planRemove(studio, given.runs[0]);
      stop.block(given);
      try {
        const stopped = await studio.run(planned.yes);
        expect(stopped.outcome, stopped.message).not.toBe("success");
        expect(stopped.message).toContain(planned.yes.join(" "));
        expectStopNames(stopped.message, plannedPathsOf(planned.res.data));
        const left = stopped.message.split(" Left: ")[1] ?? "";
        expect(left.includes(`(${given.unfinished})`)).toBe(
          stop.place === "Drive",
        );
        expect(left.includes("Any image Studio Run folder")).toBe(
          stop.studioStays,
        );
        await expectHalfRemoved(given, planned.yes);
      } finally {
        stop.clear(given);
      }
      const finished = await studio.run(planned.yes);
      expect(finished.causeCode, finished.message).toBe("SUCCESS_COMPLETED");
      await expectOnlyMarkersLeft(given, facts);
      const spendingAfter = await studio.run(["spending", "show"]);
      expect(spendingAfter.data).toEqual(spending.data);
      clearFolders(given);
    });

  test("when only the last Run record still holds the marker, the same command finishes it", async () => {
    const given = await makeTwoTries();
    const { studio, catalogue, imageStudio, root, runs } = given;
    const facts = privateFactsOf(given);
    const planned = await planRemove(studio, runs[0]);
    imageStudio.onRemove = () => {
      chmodSync(join(root, "runs"), 0o500);
    };
    const stopped = await studio.run(planned.yes);
    expect(stopped.outcome).not.toBe("success");
    imageStudio.onRemove = undefined;
    chmodSync(join(root, "runs"), 0o700);
    const first = RunKey.parse(runs[0]);
    if (!first.ok) throw new Error(first.cause);
    const record = catalogue.run(first.value);
    if (record.kind !== "found" || record.value.kind !== "active")
      throw new Error("The first Run record is not active.");
    await catalogue.writeRun(leftRunRecordOf(record.value));
    await expectHalfRemoved(given, planned.yes);
    const finished = await studio.run(planned.yes);
    expect(finished.causeCode, finished.message).toBe("SUCCESS_COMPLETED");
    await expectOnlyMarkersLeft(given, facts);
    clearFolders(given);
  });

  test("when the program dies after any one file has left, the same command finishes it", async () => {
    const given = await makeTwoTries();
    const { studio, keep, runs } = given;
    const facts = privateFactsOf(given);
    const planned = await planRemove(studio, runs[0]);
    let disk: ReturnType<typeof copyDisk> | undefined;
    keep.onBin = () => {
      disk ??= copyDisk(given);
    };
    const whole = await studio.run(planned.yes);
    expect(whole.causeCode, whole.message).toBe("SUCCESS_COMPLETED");
    if (disk === undefined) throw new Error("The disk was never copied");
    disk.restore();
    const runRecords = join(given.root, "runs");
    const files = pathsRemovedIn(whole.data).filter(
      (path) => existsSync(path) && dirname(path) !== runRecords,
    );
    expect(files.length).toBeGreaterThanOrEqual(10);
    for (let count = 0; count <= files.length; count += 1) {
      disk.restore();
      for (const path of files.slice(0, count)) unlinkSync(path);
      await expectHalfRemoved(given, planned.yes);
      const finished = await studio.run(planned.yes);
      expect(
        finished.causeCode,
        `${String(count)} files had left: ${finished.message}`,
      ).toBe("SUCCESS_COMPLETED");
      await expectOnlyMarkersLeft(given, facts);
    }
    disk.clear();
    clearFolders(given);
  });
});
