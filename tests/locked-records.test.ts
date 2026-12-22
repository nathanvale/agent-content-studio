import { describe, expect, test } from "bun:test";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  readCatalogueJson,
  writeCatalogueBytes,
} from "../src/catalogue/store.ts";
import { makePreview, skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

const permissionRepair =
  "Give your user read permission on it and its folders, then run the command again";

function lock(path: string): string {
  chmodSync(path, 0o000);
  return path;
}

function catalogueFile(
  studio: ReturnType<typeof skeleton>,
  ...parts: readonly string[]
): string {
  return join(studio.stateRoot, "catalogue", ...parts);
}

describe("a file this user may not read is refused with the permission to give", () => {
  test("artifact make plan refuses a locked Source", async () => {
    const studio = skeleton();
    lock(studio.note);
    expect(
      await studio.run(["artifact", "make", "plan", "--source", studio.note]),
    ).toMatchObject({
      causeCode: "DOMAIN_SOURCE_UNREADABLE",
      message: `The Source ${studio.note} cannot be read (EACCES). Give your user read permission on it and its folders, or pass --source with a file your user can read.`,
    });
  });

  const recorded = {
    jobs: [
      { requestKey: "run-locked:preview" },
      { requestKey: "run-open:preview" },
    ],
    artifacts: [{ artifact: "art-run-locked" }, { artifact: "art-run-open" }],
  };

  test.each([
    {
      record: "Job",
      file: ["jobs", "run-locked.preview.json"],
      shown: { ...recorded, jobs: [{ requestKey: "run-open:preview" }] },
    },
    {
      record: "Artifact",
      file: ["artifacts", "art-run-locked.json"],
      shown: { ...recorded, artifacts: [{ artifact: "art-run-open" }] },
    },
  ])(
    "state report lists a locked $record record as unreadable and still shows every other record",
    async ({ file, shown }) => {
      const studio = skeleton();
      await makePreview(studio, "run-locked");
      await makePreview(studio, "run-open");
      expect(await studio.run(["state", "report"])).toMatchObject({
        data: { ...recorded, unreadable: [] },
      });
      const path = lock(catalogueFile(studio, ...file));
      expect(await studio.run(["state", "report"])).toMatchObject({
        causeCode: "SUCCESS_UNCHANGED",
        data: {
          ...shown,
          unreadable: [`${path} cannot be read (EACCES). ${permissionRepair}`],
        },
      });
    },
  );

  test("artifact promote refuses a Preview whose Source snapshot is locked", async () => {
    const studio = skeleton();
    const key = await makePreview(studio, "run-snapshot");
    const path = lock(catalogueFile(studio, "artifacts", `${key}.source.md`));
    expect(await studio.run(["artifact", "promote", key])).toMatchObject({
      causeCode: "DOMAIN_STATE_UNREADABLE",
      message: `The Source snapshot of ${key} is unreadable: ${path} cannot be read (EACCES). ${permissionRepair}`,
    });
  });

  test("episode publish refuses a final Artifact whose audio is locked", async () => {
    const studio = skeleton();
    const key = await makePreview(studio, "run-audio");
    await studio.run(["artifact", "promote", key]);
    const path = lock(catalogueFile(studio, "artifacts", `${key}.final.audio`));
    expect(
      await studio.run(["episode", "publish", key, "--feed", "test"]),
    ).toMatchObject({
      causeCode: "DOMAIN_STATE_UNREADABLE",
      message: `The final audio of ${key} is unreadable: ${path} cannot be read (EACCES). ${permissionRepair}`,
    });
  });
});

describe("a path that fails for a reason other than permission gets no permission repair", () => {
  const longName = "k".repeat(300);

  test("a Source path that runs through a file is reported as no Source there", async () => {
    const studio = skeleton();
    const path = join(studio.note, "folder", "note.md");
    expect(
      await studio.run(["artifact", "make", "plan", "--source", path]),
    ).toMatchObject({
      causeCode: "DOMAIN_SOURCE_UNREADABLE",
      message: `No Source file at ${path}. Pass --source with the path of an existing Markdown file.`,
    });
  });

  test("a Source name longer than the disk takes is refused with a check-the-path repair", async () => {
    const studio = skeleton();
    expect(
      await studio.run(["artifact", "make", "plan", "--source", longName]),
    ).toMatchObject({
      causeCode: "DOMAIN_SOURCE_UNREADABLE",
      message: `The Source ${longName} cannot be read (ENAMETOOLONG). Check the path and its disk, or pass --source with another file.`,
    });
  });

  test("a catalogue record name longer than the disk takes is unreadable with a check-the-path repair", () => {
    const root = testFolder("locked-records-");
    const path = join(root, longName);
    expect(readCatalogueJson(root, path)).toEqual({
      kind: "unreadable",
      reason: `${path} cannot be read (ENAMETOOLONG). Check the path and its disk, then run the command again`,
    });
  });

  test("a catalogue whose folder path runs through a file holds no record, and a write there changes nothing", async () => {
    const file = join(testFolder("locked-records-"), "state");
    writeFileSync(file, "made up");
    const root = join(file, "studio", "catalogue");
    const path = join(root, "jobs", "run-made-up.json");
    expect(readCatalogueJson(root, path)).toEqual({ kind: "missing" });
    const write = writeCatalogueBytes(root, path, new Uint8Array([1]));
    expect(
      await write.then(
        () => "written",
        () => "refused",
      ),
    ).toBe("refused");
    expect(readFileSync(file, "utf8")).toBe("made up");
  });
});

test("an error without a system error code is a bug, so it still throws", () => {
  const root = testFolder("locked-records-");
  expect(() => readCatalogueJson(root, join(root, "made\0up.json"))).toThrow(
    TypeError,
  );
});
