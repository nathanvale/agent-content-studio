import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import { recordDrive } from "../scripts/record-drive.ts";
import { testFolder } from "./support/test-folder.ts";

const fixtureRoot = join(import.meta.dir, "fixtures/gog");

const { leaksIn, scrubbed, scrubMap, exitProblems } = recordDrive;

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
        `owner@example.com ${plantedId} /Users/someone/x /var/folders/ab/x ya29.made "made-up-keep-folder-01" ${"0f".repeat(32)}`,
      ),
    ).toEqual([
      "email owner@example.com",
      `Drive ID pattern ${plantedId}`,
      "private path /Users/someone",
      "private path /var/folders/ab",
      "token prefix ya29.",
    ]);
  });

  test("the recorder's scrub replaces Drive IDs, the scratch folder, local paths and emails with made-up values that pass the scrub", () => {
    const realId = `1${"Xy9-".repeat(8)}`;
    const scratch = `0${"Qr7_".repeat(8)}`;
    const home = join(homedir(), "made-up-scratch");
    const clean = scrubbed(
      {
        upload: {
          args: ["drive", "upload", `${home}/a/bagit.txt`, "--parent", scratch],
          exitCode: 0,
          stdout: `{"file":{"id":"${realId}","name":"bagit.txt"}}`,
          stderr: `Uploaded for owner@example.com to ${realId}`,
        },
      },
      new Map([
        [scratch, "made-up-keep-folder-01"],
        [home, "/made-up/tmp"],
      ]),
    );
    expect({ clean, leaks: leaksIn(JSON.stringify(clean)) }).toEqual({
      clean: {
        upload: {
          args: [
            "drive",
            "upload",
            "/made-up/tmp/a/bagit.txt",
            "--parent",
            "made-up-keep-folder-01",
          ],
          exitCode: 0,
          stdout: '{"file":{"id":"made-up-id-03","name":"bagit.txt"}}',
          stderr: "Uploaded for <account> to made-up-id-03",
        },
      },
      leaks: [],
    });
  });

  test("the recorder's scrub map hides the empty gog home that gog names in its exit 10 instructions, even by its resolved path", () => {
    const real = testFolder("record-drive-");
    const work = `${real}-link`;
    symlinkSync(real, work);
    try {
      const stderr = `Error: OAuth client credentials missing (OAuth client ID JSON)\nSave it to ${join(real, "empty-gog-home", ".config", "gogcli", "credentials.json")}\n`;
      const clean = scrubbed(
        {
          "signed-out": {
            args: ["drive", "get", "made-up-keep-folder-01"],
            exitCode: 10,
            stdout: "",
            stderr,
          },
        },
        scrubMap("made-up-keep-folder-01", work),
      );
      expect({
        stderr: clean["signed-out"]?.stderr,
        leaks: leaksIn(JSON.stringify(clean)),
      }).toEqual({
        stderr:
          "Error: OAuth client credentials missing (OAuth client ID JSON)\nSave it to /made-up/staged/empty-gog-home/.config/gogcli/credentials.json\n",
        leaks: [],
      });
    } finally {
      rmSync(work);
      rmSync(real, { recursive: true });
    }
  });

  test("the recorder names each gog output whose exit code is not the one gog documents", () => {
    expect(
      exitProblems({
        "get-folder": { exitCode: 0 },
        "get-file": { exitCode: 0 },
        "get-missing": { exitCode: 1 },
        "search-found": { exitCode: 0 },
        "search-empty": { exitCode: 3 },
        mkdir: { exitCode: 0 },
        upload: { exitCode: 0 },
        "missing-account": { exitCode: 2 },
        "signed-out": { exitCode: 4 },
        "rate-limited": { exitCode: 7 },
      }),
    ).toEqual([
      "the get-missing output exited 1, not 5",
      "gog gave no rename output",
    ]);
    const answered = Object.fromEntries(
      [
        "get-folder",
        "get-file",
        "search-found",
        "mkdir",
        "upload",
        "rename",
      ].map((name) => [name, { exitCode: 0 }]),
    );
    expect(
      exitProblems({
        ...answered,
        "get-missing": { exitCode: 5 },
        "search-empty": { exitCode: 0 },
        "missing-account": { exitCode: 2 },
        "signed-out": { exitCode: 10 },
        "rate-limited": { exitCode: 7 },
      }),
    ).toEqual([]);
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
    "every gog fixture is a real recording: each output exits as gog documents, and only the rate limit is synthesized [skip: owed: tests/fixtures/gog holds provisional fixtures until the owner runs bun run record:drive]",
    () => {
      expect(
        fixtures().map((fixture) => {
          const raw = fixture.raw.outputs;
          const outputs: [string, unknown][] =
            typeof raw === "object" && raw !== null ? Object.entries(raw) : [];
          return {
            path: fixture.path,
            exits: exitProblems(Object.fromEntries(outputs)),
            synthesized: outputs
              .filter(
                ([, output]) =>
                  Reflect.get(Object(output), "synthesized") !== undefined,
              )
              .map(([name]) => name),
          };
        }),
      ).toEqual(
        fixtures().map((fixture) => ({
          path: fixture.path,
          exits: [],
          synthesized: ["rate-limited"],
        })),
      );
    },
  );
});
