import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createCatalogueBytes } from "../src/catalogue/store.ts";
import { testFolder } from "./support/test-folder.ts";

describe("createCatalogueBytes writes a record only once", () => {
  test("a second create on the same path answers exists, keeps the first bytes and leaves no temporary file", async () => {
    const root = testFolder("catalogue-store-");
    const path = join(root, "episodes", "test", "art-made-up.guid.json");
    const first = new TextEncoder().encode('{"guid":"first"}\n');
    const second = new TextEncoder().encode('{"guid":"second"}\n');
    expect([
      await createCatalogueBytes(path, first),
      await createCatalogueBytes(path, second),
    ]).toEqual(["created", "exists"]);
    expect(readFileSync(path, "utf8")).toBe('{"guid":"first"}\n');
    expect(readdirSync(join(root, "episodes", "test"))).toEqual([
      "art-made-up.guid.json",
    ]);
  });
});
