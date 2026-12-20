import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";
import { recordDrive } from "../scripts/record-drive.ts";
import { testFolder } from "./support/test-folder.ts";

const fixtureRoot = join(import.meta.dir, "fixtures/gog");

const { leaksIn, leakPlaces, scrubbed, scrubMap, exitProblems } = recordDrive;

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

  test("the recorder's scrub replaces IDs wherever they sit and the owner's display fields, in a Drive upload answer shaped like gog's", () => {
    const fileId = `1${"Fi9_".repeat(8)}`;
    const parentId = `1${"Pa8-".repeat(8)}`;
    const driveId = `0A${"Dr7x".repeat(6)}`;
    const resourceKey = "0-Rk6yRk6yRk6y";
    const permissionId = "01234567890123456789";
    const person = "Made Up Owner";
    const photo = `https://lh3.googleusercontent.com/a/${"Ph5z".repeat(8)}=s64`;
    const answer = {
      file: {
        id: fileId,
        name: "manifest-sha256.txt",
        mimeType: "text/plain",
        md5Checksum: "0f".repeat(16),
        parents: [parentId],
        driveId,
        resourceKey,
        webViewLink: `https://drive.google.com/file/d/${fileId}/view?usp=drivesdk`,
        webContentLink: `https://drive.google.com/uc?id=${fileId}&export=download`,
        owners: [
          {
            kind: "drive#user",
            displayName: person,
            emailAddress: "owner@example.com",
            permissionId,
            photoLink: photo,
            me: true,
          },
        ],
        lastModifyingUser: {
          displayName: person,
          permissionId,
          photoLink: photo,
        },
      },
    };
    const clean = scrubbed(
      {
        upload: {
          args: [
            "drive",
            "upload",
            "/made-up/staged/manifest-sha256.txt",
            "--parent",
            parentId,
          ],
          exitCode: 0,
          stdout: `${JSON.stringify(answer, null, 2)}\n`,
          stderr: "",
        },
        rename: {
          args: ["drive", "rename", fileId, "manifest-sha256.txt"],
          exitCode: 0,
          stdout: JSON.stringify({ file: { id: fileId, parents: [parentId] } }),
          stderr: "",
        },
      },
      new Map(),
    );
    const text = JSON.stringify(clean);
    const sameId = (output: string | undefined) =>
      /"id": ?"(made-up-id-\d+)"/.exec(output ?? "")?.[1];
    expect({
      leaks: leaksIn(text),
      left: [
        fileId,
        parentId,
        driveId,
        resourceKey,
        permissionId,
        person,
        photo,
      ].filter((value) => text.includes(value)),
      md5Kept: text.includes("0f".repeat(16)),
      sameIdAcrossOutputs:
        sameId(clean.upload?.stdout) !== undefined &&
        sameId(clean.upload?.stdout) === sameId(clean.rename?.stdout),
      people: clean.upload?.stdout.split('"made-up person"').length,
    }).toEqual({
      leaks: [],
      left: [],
      md5Kept: true,
      sameIdAcrossOutputs: true,
      people: 3,
    });
  });

  test("the recorder's scrub replaces the longest known value first, so a work folder inside the temporary folder keeps its own stand-in", () => {
    const clean = scrubbed(
      {
        "signed-out": {
          args: [],
          exitCode: 10,
          stdout: "",
          stderr: "see /made-up-root/work/x",
        },
      },
      new Map([
        ["/made-up-root", "/made-up/tmp"],
        ["/made-up-root/work", "/made-up/staged"],
      ]),
    );
    expect(clean["signed-out"]?.stderr).toBe("see /made-up/staged/x");
  });

  test("the recorder's scrub removes a display name from plain stderr text and a real-shaped ID that sits only in args and stderr", () => {
    const loose = `1${"Zq2-".repeat(8)}`;
    const person = "Made Up Owner";
    const clean = scrubbed(
      {
        "get-file": {
          args: ["drive", "get", loose],
          exitCode: 1,
          stdout: JSON.stringify({ error: { owner: { displayName: person } } }),
          stderr: `Owner: ${person}; file ${loose} is locked\n`,
        },
      },
      new Map(),
    );
    const text = JSON.stringify(clean);
    expect({
      left: [loose, person].filter((value) => text.includes(value)),
      stderr: clean["get-file"]?.stderr,
    }).toEqual({
      left: [],
      stderr: "Owner: made-up person; file made-up-id-01 is locked\n",
    });
  });

  test("a leak the scrub missed is named by its kind and place, never by its value", () => {
    const id = `1${"Lk4_".repeat(8)}`;
    const home = homedir();
    const values = [id, "owner@example.com", home, "ya29.secret"];
    const places = leakPlaces({
      "get-file": {
        args: ["drive", "get", id],
        exitCode: 0,
        stdout: '{"owner":"owner@example.com"}',
        stderr: `token ya29.secret at ${home}/x`,
      },
    });
    expect({
      places,
      values: values.filter((value) => places.join(" ").includes(value)),
    }).toEqual({
      places: [
        "Drive ID pattern in get-file.args",
        "email in get-file.stdout",
        "private path in get-file.stderr",
        "token prefix in get-file.stderr",
      ],
      values: [],
    });
  });

  test("the recorder names each gog output whose exit code is not the one gog documents", () => {
    expect(
      exitProblems({
        "get-folder": { exitCode: 0 },
        "get-folder-read-only": { exitCode: 0 },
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
        "get-folder-read-only",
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
    "every gog fixture is a real recording: each output exits as gog documents, and only the read-only folder and rate limit are synthesized [skip: owed: tests/fixtures/gog holds provisional fixtures until the owner runs bun run record:drive]",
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
          synthesized: ["get-folder-read-only", "rate-limited"],
        })),
      );
    },
  );
});
