import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { partialWrite } from "../src/catalogue/partial-write.ts";
import {
  createCatalogueBytes,
  readCatalogueJson,
  writeCatalogueBytes,
} from "../src/catalogue/store.ts";
import { testFolder } from "./support/test-folder.ts";

const encode = (text: string) => new TextEncoder().encode(text);

const rejection = (pending: Promise<unknown>): Promise<string> =>
  pending.then(
    () => "resolved",
    (error: Error) => error.message,
  );

describe("createCatalogueBytes writes a record only once", () => {
  test("a second create on the same path answers exists, keeps the first bytes and leaves no temporary file", async () => {
    const root = testFolder("catalogue-store-");
    const path = join(root, "episodes", "test", "art-made-up.guid.json");
    expect([
      await createCatalogueBytes(root, path, encode('{"guid":"first"}\n')),
      await createCatalogueBytes(root, path, encode('{"guid":"second"}\n')),
    ]).toEqual(["created", "exists"]);
    expect(readFileSync(path, "utf8")).toBe('{"guid":"first"}\n');
    expect(readdirSync(join(root, "episodes", "test"))).toEqual([
      "art-made-up.guid.json",
    ]);
  });

  test("a created record is readable only by its owner", async () => {
    const root = testFolder("catalogue-store-");
    const path = join(root, "episodes", "test", "art-owner.guid.json");
    await createCatalogueBytes(root, path, encode("{}\n"));
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });
});

describe("writeCatalogueBytes replaces a record", () => {
  test("an overwrite holds the new bytes, is readable only by its owner and leaves no temporary file", async () => {
    const root = testFolder("catalogue-store-");
    const path = join(root, "jobs", "job-made-up.json");
    await writeCatalogueBytes(root, path, encode("first\n"));
    chmodSync(path, 0o644);
    await writeCatalogueBytes(root, path, encode("second\n"));
    expect(readFileSync(path, "utf8")).toBe("second\n");
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(root, "jobs"))).toEqual(["job-made-up.json"]);
  });

  test("a record that is a symbolic link is refused with a repair and left as a link", async () => {
    const root = testFolder("catalogue-store-");
    const elsewhere = testFolder("catalogue-elsewhere-");
    mkdirSync(join(root, "jobs"));
    const target = join(elsewhere, "outside.json");
    writeFileSync(target, "outside\n");
    const path = join(root, "jobs", "job-linked.json");
    symlinkSync(target, path);
    const message = await rejection(
      writeCatalogueBytes(root, path, encode("new\n")),
    );
    expect(message).toContain("symbolic link");
    expect(message).toEndWith("then run the command again.");
    expect(message).not.toContain("..");
    expect(lstatSync(path).isSymbolicLink()).toBe(true);
    expect(readFileSync(target, "utf8")).toBe("outside\n");
  });

  test("a catalogue folder that is a symbolic link is refused and nothing is made outside the catalogue", async () => {
    const root = testFolder("catalogue-store-");
    const elsewhere = testFolder("catalogue-elsewhere-");
    symlinkSync(elsewhere, join(root, "episodes"));
    const path = join(root, "episodes", "test", "art-linked.guid.json");
    const message = await rejection(
      createCatalogueBytes(root, path, encode("{}\n")),
    );
    expect(message).toContain("symbolic link");
    expect(readdirSync(elsewhere)).toEqual([]);
    expect(lstatSync(join(root, "episodes")).isSymbolicLink()).toBe(true);
  });
});

describe("createCatalogueBytes and links", () => {
  test("a create-only record that is a symbolic link is refused and left as a link", async () => {
    const root = testFolder("catalogue-store-");
    const elsewhere = testFolder("catalogue-elsewhere-");
    mkdirSync(join(root, "episodes"));
    const target = join(elsewhere, "outside.json");
    writeFileSync(target, "outside\n");
    const path = join(root, "episodes", "art-linked.guid.json");
    symlinkSync(target, path);
    const message = await rejection(
      createCatalogueBytes(root, path, encode("{}\n")),
    );
    expect(message).toContain("symbolic link");
    expect(lstatSync(path).isSymbolicLink()).toBe(true);
    expect(readFileSync(target, "utf8")).toBe("outside\n");
  });

  test("a record still hard-linked by another writer answers exists once that writer lets go", async () => {
    const root = testFolder("catalogue-store-");
    mkdirSync(join(root, "episodes"));
    const path = join(root, "episodes", "art-racing.guid.json");
    writeFileSync(path, '{"guid":"theirs"}\n');
    const theirTemporary = join(root, "episodes", ".theirs.writing");
    linkSync(path, theirTemporary);
    setTimeout(() => {
      rmSync(theirTemporary);
    }, 30);
    expect(
      await createCatalogueBytes(root, path, encode('{"guid":"ours"}\n')),
    ).toBe("exists");
    expect(readFileSync(path, "utf8")).toBe('{"guid":"theirs"}\n');
  });

  test("a record that stays hard-linked is refused with the kernel's repair", async () => {
    const root = testFolder("catalogue-store-");
    mkdirSync(join(root, "episodes"));
    const path = join(root, "episodes", "art-stuck.guid.json");
    writeFileSync(path, "{}\n");
    linkSync(path, join(root, "episodes", ".stuck.writing"));
    const message = await rejection(
      createCatalogueBytes(root, path, encode("{}\n")),
    );
    expect(message).toContain("hard link");
    expect(message).toEndWith("then run the command again.");
  });

  test("a record still hard-linked to a writer's temporary file names that file and asks to wait first", async () => {
    const root = testFolder("catalogue-store-");
    mkdirSync(join(root, "episodes"));
    const path = join(root, "episodes", "art-left.guid.json");
    writeFileSync(path, '{"guid":"first"}\n');
    const leftover = join(
      root,
      "episodes",
      ".art-left.guid.json.tmp-4242-0b6f1c9e-2d1a-4c55-9f0e-7a1d2b3c4d5e",
    );
    linkSync(path, leftover);
    for (const write of [
      () => createCatalogueBytes(root, path, encode("{}\n")),
      () => writeCatalogueBytes(root, path, encode("{}\n")),
    ]) {
      const message = await rejection(write());
      expect(message).toContain(leftover);
      expect(message).toContain("may still be finishing");
      expect(message).not.toContain("interrupted");
      expect(message).toContain(
        "remove it only when no other agent-content-studio command is running",
      );
    }
    expect(readFileSync(path, "utf8")).toBe('{"guid":"first"}\n');
    expect(lstatSync(leftover).isFile()).toBe(true);
  });
});

class Gone extends Error {
  readonly code = "ENOENT";
  constructor(path: string) {
    super(`ENOENT: no such file, lstat '${path}'`);
  }
}

function recordWithWriterName(): { path: string; writerName: string } {
  const root = testFolder("catalogue-store-");
  mkdirSync(join(root, "episodes"));
  const path = join(root, "episodes", "art-race.guid.json");
  writeFileSync(path, '{"guid":"theirs"}\n');
  const writerName = join(
    root,
    "episodes",
    ".art-race.guid.json.tmp-4242-0b6f1c9e-2d1a-4c55-9f0e-7a1d2b3c4d5e",
  );
  linkSync(path, writerName);
  return { path, writerName };
}

describe("partialWrite finds a writer's name still linked to a record", () => {
  test("a writer's name still linked to the record is found", async () => {
    const { path, writerName } = recordWithWriterName();
    expect(await partialWrite(path)).toBe(writerName);
  });

  test("a writer's name removed between the listing and its inspection is skipped", async () => {
    const { path, writerName } = recordWithWriterName();
    const removedMidScan = (inspected: string) => {
      if (inspected !== writerName) return lstat(inspected);
      rmSync(writerName);
      return Promise.reject(new Gone(inspected));
    };
    expect(await partialWrite(path, removedMidScan)).toBeUndefined();
  });
});

test("a record that is not JSON is unreadable, and the reason holds none of its words", () => {
  const root = testFolder("catalogue-store-");
  const path = join(root, "made-up.json");
  writeFileSync(path, "{ janedoe@example.com }");
  expect(readCatalogueJson(root, path)).toEqual({
    kind: "unreadable",
    reason: "made-up.json is not UTF-8 JSON",
  });
});
