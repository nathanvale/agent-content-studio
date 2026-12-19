import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ProgramRequest } from "agent-cli-kernel";
import { driveKeepFor } from "../src/commands/keep-wiring.ts";
import { keepCopyFor } from "../src/keep/rules.ts";
import { RecordedDrive, keepFolder } from "./support/fakes/drive.ts";
import { makePreview, skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

setDefaultTimeout(30_000);

const cli = join(import.meta.dir, "../src/cli.ts");

test("the Keep manifest of a made-up final Artifact", () => {
  const copy = keepCopyFor({
    artifact: "art-run-snapshot",
    audio: new TextEncoder().encode("made-up audio bytes"),
    sourceText: "# Made up\n",
    provenance: { sourceName: "made-up.md", studio: "fake" },
  });
  const text = (path: string) =>
    new TextDecoder().decode(
      copy.files.find((file) => file.path === path)?.bytes,
    );
  expect({
    name: copy.name,
    contentHash: copy.contentHash,
    paths: copy.files.map((file) => file.path),
    bagit: text("bagit.txt"),
    manifest: text("manifest-sha256.txt"),
  }).toMatchInlineSnapshot(`
    {
      "bagit": 
    "BagIt-Version: 1.0
    Tag-File-Character-Encoding: UTF-8
    "
    ,
      "contentHash": "e9cc3ca4ba81cf6808fc40d2449c79227e9ac068b3b26e4a8c90c88a8ff59ce2",
      "manifest": 
    "9f2d2461c54a93051268823dbbd54e7160d76b2daacb971d75c3160247eebc27  data/audio.m4a
    cb863cefdc5c1d4d53f020fb388d42f18d32990cef58ced1f1b7d06dc161b19e  data/provenance.json
    b7d76267f4dec6bc6171736a4d7310aaaae2eb179ac25175f372b6d36a6c6d55  data/source.md
    "
    ,
      "name": "art-run-snapshot-e9cc3ca4ba81",
      "paths": [
        "bagit.txt",
        "data/audio.m4a",
        "data/provenance.json",
        "data/source.md",
        "manifest-sha256.txt",
      ],
    }
  `);
});

function inspectOver(drive: RecordedDrive, seen: ProgramRequest[]) {
  return (request: ProgramRequest) => {
    seen.push(request);
    return drive.gog(request.args).then((answer) => ({
      ...answer,
      terminationConfirmed: true,
      outputTruncated: false,
    }));
  };
}

describe("the drive Keep Adapter in the composition root", () => {
  test("gog output past the read limit is refused, not parsed", async () => {
    const home = testFolder("keep-wiring-");
    try {
      writeFileSync(
        join(home, "settings.json"),
        JSON.stringify({ "keep-folder": keepFolder }),
      );
      const adapter = driveKeepFor(home, "/made-up/bin/gog");
      if (adapter.kind !== "per-run") throw new Error("not per-run");
      const made = adapter.make(() =>
        Promise.resolve({
          stdout: '{"file":',
          stderr: "",
          exitCode: 0,
          terminationConfirmed: true,
          outputTruncated: true,
        }),
      );
      if (!made.ok) throw new Error(made.cause);
      expect(await made.value.ready()).toMatchObject({
        kind: "refused",
        cause:
          "The Keep Port cannot reach Drive (gog did not finish, or wrote more than the Keep Port reads: gog wrote more output than the Keep Port reads)",
      });
    } finally {
      rmSync(home, { recursive: true });
    }
  });

  test("the keep-folder Setting comes from the user Layer in user state, and is refused with a made-up example when unset or malformed", () => {
    const home = testFolder("keep-wiring-");
    try {
      const where = join(home, "settings.json");
      const make = () => {
        const adapter = driveKeepFor(home, "/made-up/bin/gog");
        if (adapter.kind !== "per-run") return adapter.kind;
        const made = adapter.make(() =>
          Promise.reject(new Error("no program runs here")),
        );
        return made.ok ? "made" : `${made.cause}. ${made.repair}`;
      };
      const unset = make();
      writeFileSync(where, "not json");
      const unreadable = make();
      writeFileSync(where, JSON.stringify({ "keep-folder": "has a space" }));
      const malformed = make();
      writeFileSync(where, JSON.stringify({ "keep-folder": keepFolder }));
      const set = make();
      expect({ unset, unreadable, malformed, set }).toEqual({
        unset: `The keep-folder Setting is not set in the user Layer at ${where}. Write { "keep-folder": "<the ID of a Drive folder you own>" } to ${where}, then run this command again.`,
        unreadable: `The user Layer at ${where} is not UTF-8 JSON (JSON Parse error: Unexpected identifier "not"). Rewrite ${where} as a JSON object such as { "keep-folder": "<the ID of a Drive folder you own>" }, then run this command again.`,
        malformed: `The keep-folder Setting in ${where} is not a Drive folder ID: 10 to 128 letters, digits, dashes or underscores. Copy the folder ID from the folder's Drive address into ${where} as { "keep-folder": "<the ID of a Drive folder you own>" }.`,
        set: "made",
      });
    } finally {
      rmSync(home, { recursive: true });
    }
  });

  test("with no gog on PATH the Keep Port is refused with the install repair", () => {
    const home = testFolder("keep-wiring-");
    try {
      writeFileSync(
        join(home, "settings.json"),
        JSON.stringify({ "keep-folder": keepFolder }),
      );
      const adapter = driveKeepFor(home, null);
      const made =
        adapter.kind === "per-run"
          ? adapter.make(() => Promise.reject(new Error("no program runs")))
          : undefined;
      expect(made).toEqual({
        ok: false,
        cause: "The Keep Port runs gog, and gog is not on PATH",
        repair:
          "Install gog, sign it in with gog auth add <your Google account> --services drive, then run this command again.",
      });
    } finally {
      rmSync(home, { recursive: true });
    }
  });

  test("the composed Adapter runs gog through the run's programs add-on, stages the bag in a temporary folder and removes it after the put", async () => {
    const home = testFolder("keep-wiring-");
    try {
      writeFileSync(
        join(home, "settings.json"),
        JSON.stringify({ "keep-folder": keepFolder }),
      );
      const drive = new RecordedDrive();
      const seen: ProgramRequest[] = [];
      const adapter = driveKeepFor(home, "/made-up/bin/gog");
      if (adapter.kind !== "per-run") throw new Error("not per-run");
      const made = adapter.make(inspectOver(drive, seen));
      if (!made.ok) throw new Error(made.cause);
      const copy = keepCopyFor({
        artifact: "art-run-wiring",
        audio: new TextEncoder().encode("made-up audio bytes"),
        sourceText: "# Made up\n",
        provenance: {},
      });
      expect(await made.value.ready()).toEqual({ kind: "ready" });
      await made.value.put(copy);
      const staged = drive.calls
        .filter(([, verb]) => verb === "upload")
        .map((call) => call[2] ?? "");
      expect({
        executables: [
          ...new Set(seen.map((request) => String(request.executable))),
        ],
        flags: [
          ...new Set(seen.map((request) => request.args.slice(-2).join(" "))),
        ],
        staged: staged.length,
        left: staged.filter((path) => existsSync(path)),
        found: await made.value.find(copy.contentHash),
      }).toEqual({
        executables: ["/made-up/bin/gog"],
        flags: ["--json --no-input"],
        staged: 5,
        left: [],
        found: { name: copy.contentHash, contentHash: copy.contentHash },
      });
    } finally {
      rmSync(home, { recursive: true });
    }
  });
});

test("the released CLI promotes through the drive Keep Adapter: it reads keep-folder from user state and looks for gog on PATH", async () => {
  const studio = skeleton({ stateFolder: "xdg/agent-content-studio" });
  try {
    const key = await makePreview(studio, "run-released");
    const promote = () => {
      const ran = Bun.spawnSync(
        [process.execPath, cli, "artifact", "promote", key],
        {
          cwd: studio.home,
          env: {
            HOME: studio.home,
            PATH: "/made-up/empty-path",
            XDG_STATE_HOME: join(studio.home, "xdg"),
            NO_COLOR: "1",
          },
          stdout: "pipe",
          stderr: "pipe",
          timeout: 20_000,
        },
      );
      return { exitCode: ran.exitCode, stderr: ran.stderr.toString() };
    };
    const where = join(studio.stateRoot, "settings.json");
    const unset = promote();
    mkdirSync(studio.stateRoot, { recursive: true });
    writeFileSync(where, JSON.stringify({ "keep-folder": keepFolder }));
    const noGog = promote();
    expect({ unset, noGog }).toEqual({
      unset: {
        exitCode: 3,
        stderr: `agent-content-studio: The keep-folder Setting is not set in the user Layer at ${where}. Write { "keep-folder": "<the ID of a Drive folder you own>" } to ${where}, then run this command again. [DOMAIN_KEEP_REFUSED]\nRepair: Do what the message names: sign gog in to Drive, or set the keep-folder Setting in user state. Then run this command again.\n`,
      },
      noGog: {
        exitCode: 3,
        stderr:
          "agent-content-studio: The Keep Port runs gog, and gog is not on PATH. Install gog, sign it in with gog auth add <your Google account> --services drive, then run this command again. [DOMAIN_KEEP_REFUSED]\nRepair: Do what the message names: sign gog in to Drive, or set the keep-folder Setting in user state. Then run this command again.\n",
      },
    });
  } finally {
    rmSync(studio.home, { recursive: true });
  }
});
