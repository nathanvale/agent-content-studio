import { describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { join } from "node:path";
import {
  createCatalogueBytes,
  writeCatalogueBytes,
} from "../src/catalogue/store.ts";
import { testFolder } from "./support/test-folder.ts";

const encode = (text: string) => new TextEncoder().encode(text);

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

  test("a record that is a symbolic link is refused with a repair and left as it was", async () => {
    const root = testFolder("catalogue-store-");
    const elsewhere = testFolder("catalogue-elsewhere-");
    mkdirSync(join(root, "jobs"));
    const target = join(elsewhere, "outside.json");
    await writeCatalogueBytes(elsewhere, target, encode("outside\n"));
    const path = join(root, "jobs", "job-linked.json");
    symlinkSync(target, path);
    const message = await writeCatalogueBytes(root, path, encode("new\n")).then(
      () => "resolved",
      (error: Error) => error.message,
    );
    expect(message).toContain("was not written");
    expect(message).toContain("run the command again");
    expect(readFileSync(target, "utf8")).toBe("outside\n");
  });
});
