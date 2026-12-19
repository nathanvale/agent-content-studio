import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

const fixtureRoot = join(import.meta.dir, "fixtures/gog");

const emailPattern =
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const longTokenPattern = /[A-Za-z0-9_-]{25,}/g;
const privatePathPattern = /\/(?:Users|home)\/[^/\s"]+/g;
const tokenPrefixPattern = /ya29\.|1\/\/0/g;

function leaksIn(text: string): string[] {
  const driveIds = [...text.matchAll(longTokenPattern)]
    .map(([token]) => token)
    .filter(
      (token) => !/^[0-9a-f]+$/.test(token) && !token.startsWith("made-up"),
    );
  return [
    ...[...text.matchAll(emailPattern)].map(([found]) => `email ${found}`),
    ...driveIds.map((found) => `Drive ID pattern ${found}`),
    ...[...text.matchAll(privatePathPattern)].map(
      ([found]) => `private path ${found}`,
    ),
    ...[...text.matchAll(tokenPrefixPattern)].map(
      ([found]) => `token prefix ${found}`,
    ),
  ];
}

function fixtureFiles(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory()
      ? fixtureFiles(join(folder, entry.name))
      : [join(folder, entry.name)],
  );
}

type Fixture = {
  readonly path: string;
  readonly folder: string;
  readonly raw: Record<string, unknown>;
};

function fixtures(): Fixture[] {
  return fixtureFiles(fixtureRoot).map((path) => {
    const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
    return {
      path: relative(fixtureRoot, path),
      folder: relative(fixtureRoot, path).split("/")[0] ?? "",
      raw:
        typeof raw === "object" && raw !== null && !Array.isArray(raw)
          ? Object.fromEntries(Object.entries(raw))
          : {},
    };
  });
}

const provisional = fixtures().some(
  (fixture) => fixture.raw.provisional !== false,
);

describe("the scrub test for recorded gog output (AC-14)", () => {
  test("the scrub finds a planted email, Drive ID, private path and token, and passes made-up IDs and hex digests", () => {
    const plantedId = `1${"Ab3_".repeat(8)}`;
    expect(
      leaksIn(
        `owner@example.com ${plantedId} /Users/someone/x ya29.made "made-up-keep-folder-01" ${"0f".repeat(32)}`,
      ),
    ).toEqual([
      "email owner@example.com",
      `Drive ID pattern ${plantedId}`,
      "private path /Users/someone",
      "token prefix ya29.",
    ]);
  });

  test("no gog fixture holds an email address, a real Drive ID pattern, a private path or a token", () => {
    const found = fixtureFiles(fixtureRoot).flatMap((path) =>
      leaksIn(readFileSync(path, "utf8")).map(
        (leak) => `${relative(fixtureRoot, path)}: ${leak}`,
      ),
    );
    expect(found).toEqual([]);
  });

  test("each gog fixture is named by the gog version it records, and says whether it is provisional", () => {
    const named = fixtures().map((fixture) => ({
      path: fixture.path,
      gog: fixture.raw.gog,
      provisional: typeof fixture.raw.provisional,
    }));
    expect(named).toEqual(
      named.map((entry) => ({
        path: entry.path,
        gog: entry.path.split("/")[0],
        provisional: "boolean",
      })),
    );
  });

  test("a provisional fixture says it was not recorded and names the command that records it; a real one names the recorder", () => {
    const stamps = fixtures().map((fixture) =>
      fixture.raw.provisional === false
        ? fixture.raw.recordedBy === "scripts/record-drive.ts"
        : fixture.raw.recordedBy === null &&
          String(fixture.raw.provisionalReason).includes(
            "bun run record:drive",
          ),
    );
    expect(stamps).toEqual(stamps.map(() => true));
  });

  test.skipIf(provisional)(
    "the gog fixtures are real recordings by scripts/record-drive.ts [skip: owed: tests/fixtures/gog holds provisional fixtures until the owner runs bun run record:drive]",
    () => {
      expect(
        fixtures().map((fixture) => [
          fixture.path,
          fixture.raw.provisional,
          fixture.raw.recordedBy,
        ]),
      ).toEqual(
        fixtures().map((fixture) => [
          fixture.path,
          false,
          "scripts/record-drive.ts",
        ]),
      );
    },
  );
});
