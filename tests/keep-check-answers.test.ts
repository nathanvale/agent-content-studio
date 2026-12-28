import { describe, expect, test } from "bun:test";
import { DriveKeep } from "../src/drive/keep.ts";
import { RecordedDrive, keepFolder } from "./support/fakes/drive.ts";

const contentHash = "a".repeat(64);
const folderType = "application/vnd.google-apps.folder";
const bag = (id: string) => ({ id, name: contentHash, mimeType: folderType });

function keepAnswering(answer: unknown): {
  readonly keep: DriveKeep;
  readonly drive: RecordedDrive;
} {
  const drive = new RecordedDrive();
  const keep = new DriveKeep({
    folder: keepFolder,
    account: { ok: true, value: "made-up@example.com" },
    gog: (args) =>
      args.includes("search")
        ? Promise.resolve({
            kind: "exited",
            exitCode: 0,
            stdout: JSON.stringify(answer),
            stderr: "",
          })
        : drive.gog(args),
    write: drive.write,
    stage: drive.stage,
  });
  return { keep, drive };
}

const checked = (answer: unknown) =>
  keepAnswering(answer).keep.check({ contentHash, entries: [] });

describe("a Drive search answer that cannot be trusted is never read as a missing copy", () => {
  test.each([
    ["has_more is text", { files: [], has_more: "true" }],
    ["has_more is null", { files: [], has_more: null }],
    ["nextPageToken is a number", { files: [], nextPageToken: 7 }],
    ["nextPageToken is null", { files: [], nextPageToken: null }],
  ])("when %s, the copy is not checked", async (_name, answer) => {
    expect(await checked(answer)).toMatchObject({
      kind: "not-checked",
      scope: "copy",
      cause:
        "gog answered a Drive search with a has_more that is not true or false, or a nextPageToken that is not text",
    });
  });

  test("when a found item has no mimeType, the copy is not checked and no second copy is made", async () => {
    const answer = { files: [{ id: "made-up-bag", name: contentHash }] };
    expect(await checked(answer)).toMatchObject({
      kind: "not-checked",
      scope: "copy",
      cause: "gog listed a Drive item without a mimeType",
    });
    const { keep, drive } = keepAnswering(answer);
    const refusal = await keep
      .put({ name: "made-up", contentHash, files: [] }, keepFolder)
      .then(
        () => "kept",
        (error: unknown) => String(error),
      );
    expect(refusal).toContain("gog listed a Drive item without a mimeType");
    expect(drive.writes).toEqual([]);
  });

  test("an unfinished list names no item count that Drive did not give", async () => {
    const answer = await checked({ files: [], nextPageToken: "more" });
    expect(answer).toMatchObject({
      kind: "not-checked",
      cause:
        "Drive did not return the whole list for a search, so an item may be missing from it",
    });
    expect(JSON.stringify(answer)).not.toContain("100");
  });

  test("the repair for two live copies works for a search that covers all of Drive", async () => {
    const answer = await checked({
      files: [bag("made-up-1"), bag("made-up-2")],
    });
    expect(answer).toMatchObject({
      kind: "not-checked",
      repair:
        "Keep one valid copy in Drive, rename or remove the extra copies by hand, then run keep check again.",
    });
  });

  test("a complete, empty answer still says the copy is missing", async () => {
    expect(
      await checked({ files: [], has_more: false, nextPageToken: "" }),
    ).toMatchObject({ kind: "missing", place: null });
  });
});
