import { describe, expect, setDefaultTimeout, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { boundary } from "agent-cli-kernel";
import type { ProgramRequest } from "agent-cli-kernel";
import { DriveKeep } from "../src/drive/keep.ts";
import { driveKeepFor } from "../src/commands/keep-wiring.ts";
import { keepCopyFor } from "../src/keep/rules.ts";
import { RecordedDrive, keepFolder } from "./support/fakes/drive.ts";
import { makePreview, skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";
import { foundAt } from "./support/program-ready.ts";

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

const madeUpAccount = "made-up@example.com";
const bothSettings = JSON.stringify({
  "keep-folder": keepFolder,
  "keep-account": madeUpAccount,
});

function programsOver(
  drive: RecordedDrive,
  seen: { channel: string; request: ProgramRequest }[],
) {
  const over = (channel: string) => (request: ProgramRequest) => {
    seen.push({ channel, request });
    return drive.gog(request.args).then((answer) => ({
      kind: "ran" as const,
      ...answer,
      terminationConfirmed: true,
      outputTruncated: false,
    }));
  };
  return { inspect: over("inspect"), write: over("write") };
}

const refuseAll = {
  inspect: () => Promise.reject(new Error("no program runs here")),
  write: () => Promise.reject(new Error("no program runs here")),
};

describe("the drive Keep Adapter in the composition root", () => {
  test("gog output past the read limit is refused, not parsed", async () => {
    const home = testFolder("keep-wiring-");
    try {
      writeFileSync(join(home, "settings.json"), bothSettings);
      const adapter = driveKeepFor(home, foundAt("/made-up/bin/gog"));
      if (adapter.kind !== "per-run") throw new Error("not per-run");
      const truncated = () =>
        Promise.resolve({
          kind: "ran" as const,
          stdout: '{"file":',
          stderr: "",
          exitCode: 0,
          terminationConfirmed: true,
          outputTruncated: true,
        });
      const made = adapter.make({ inspect: truncated, write: truncated });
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

  test("the keep-folder and keep-account Settings come from the user Layer in user state, and are refused with a made-up example when unset or malformed", async () => {
    const home = testFolder("keep-wiring-");
    try {
      const where = join(home, "settings.json");
      const make = () => {
        const adapter = driveKeepFor(home, foundAt("/made-up/bin/gog"));
        if (adapter.kind !== "per-run") return adapter.kind;
        const made = adapter.make(refuseAll);
        return made.ok ? "made" : `${made.cause}. ${made.repair}`;
      };
      const unset = make();
      writeFileSync(where, `{ "keep-account": ${madeUpAccount} }`);
      const unreadable = make();
      writeFileSync(where, JSON.stringify({ "keep-folder": "has a space" }));
      const malformed = make();
      writeFileSync(where, JSON.stringify({ "keep-folder": keepFolder }));
      const set = make();
      const ready = async () => {
        const adapter = driveKeepFor(home, foundAt("/made-up/bin/gog"));
        if (adapter.kind !== "per-run") return adapter.kind;
        const made = adapter.make(refuseAll);
        if (!made.ok) return made.cause;
        const answer = await made.value.ready();
        return answer.kind === "ready"
          ? "ready"
          : `${answer.cause}. ${answer.repair}`;
      };
      const noAccount = await ready();
      writeFileSync(
        where,
        JSON.stringify({ "keep-folder": keepFolder, "keep-account": "no at" }),
      );
      const badAccount = await ready();
      expect({ noAccount, badAccount }).toEqual({
        noAccount: `The keep-account Setting is not set in the user Layer at ${where}. Add { "keep-account": "<the Google account that owns the keep-folder>" } to ${where}, then run this command again. gog auth list names the accounts gog has signed in; sign in one that is not there yet with gog auth add <account> --services drive --drive-scope file.`,
        badAccount: `The keep-account Setting in ${where} is not a Google account: one email address. Write the Google account's email address into ${where} as { "keep-account": "<the Google account that owns the keep-folder>" }. gog auth list names the accounts gog has signed in; sign in one that is not there yet with gog auth add <account> --services drive --drive-scope file.`,
      });
      expect({ unset, unreadable, malformed, set }).toEqual({
        unset: `The keep-folder Setting is not set in the user Layer at ${where}. Write { "keep-folder": "<the ID of a Drive folder you own>" } to ${where}, then run this command again.`,
        unreadable: `The user Layer at ${where} is not UTF-8 JSON. Rewrite ${where} as a JSON object such as { "keep-folder": "<the ID of a Drive folder you own>" }, then run this command again.`,
        malformed: `The keep-folder Setting in ${where} is not a Drive folder ID: 10 to 128 letters, digits, dashes or underscores. Copy the folder ID from the folder's Drive address into ${where} as { "keep-folder": "<the ID of a Drive folder you own>" }.`,
        set: "made",
      });
    } finally {
      rmSync(home, { recursive: true });
    }
  });

  test("with no gog on PATH the Keep Port is refused with the install repair", async () => {
    const home = testFolder("keep-wiring-");
    try {
      writeFileSync(join(home, "settings.json"), bothSettings);
      const adapter = driveKeepFor(home, foundAt(null));
      const made =
        adapter.kind === "per-run" ? adapter.make(refuseAll) : undefined;
      if (made?.ok !== true) throw new Error("no Keep Port");
      expect(await made.value.ready()).toEqual({
        kind: "refused",
        cause: "The Keep Port runs gog, and gog is not on PATH",
        repair:
          "Install gog. If gog auth list does not name your Google account, sign it in with gog auth add <your Google account> --services drive --drive-scope file. Then run this command again.",
      });
    } finally {
      rmSync(home, { recursive: true });
    }
  });

  test("the composed Adapter runs gog through the run's programs add-on, stages the bag in a temporary folder and removes it after the put", async () => {
    const home = testFolder("keep-wiring-");
    try {
      writeFileSync(join(home, "settings.json"), bothSettings);
      const drive = new RecordedDrive();
      const seen: { channel: string; request: ProgramRequest }[] = [];
      const adapter = driveKeepFor(home, foundAt("/made-up/bin/gog"));
      if (adapter.kind !== "per-run") throw new Error("not per-run");
      const made = adapter.make(programsOver(drive, seen));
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
          ...new Set(seen.map(({ request }) => String(request.executable))),
        ],
        flags: [
          ...new Set(
            seen.map(({ request }) =>
              [...request.args.slice(0, 2), ...request.args.slice(-2)].join(
                " ",
              ),
            ),
          ),
        ],
        channels: [
          ...new Set(
            seen.map(
              ({ channel, request }) => `${channel} ${request.args[3] ?? ""}`,
            ),
          ),
        ].sort(),
        staged: staged.length,
        left: staged.filter((path) => existsSync(path)),
        found: await made.value.find(copy.contentHash),
      }).toEqual({
        executables: ["/made-up/bin/gog"],
        flags: [`--account ${madeUpAccount} --json --no-input`],
        channels: [
          "inspect get",
          "inspect search",
          "write mkdir",
          "write rename",
          "write upload",
        ],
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
    writeFileSync(where, bothSettings);
    const noGog = promote();
    expect({ unset, noGog }).toEqual({
      unset: {
        exitCode: 3,
        stderr: `agent-content-studio: The keep-folder Setting is not set in the user Layer at ${where}. Write { "keep-folder": "<the ID of a Drive folder you own>" } to ${where}, then run this command again. [DOMAIN_KEEP_REFUSED]\nRepair: Do what the message names: follow the Keep Adapter's repair, or set the keep-folder or keep-account Setting in user state. Then run this command again.\n`,
      },
      noGog: {
        exitCode: 3,
        stderr:
          "agent-content-studio: The Keep Port runs gog, and gog is not on PATH. Install gog. If gog auth list does not name your Google account, sign it in with gog auth add <your Google account> --services drive --drive-scope file. Then run this command again. [DOMAIN_KEEP_REFUSED]\nRepair: Do what the message names: follow the Keep Adapter's repair, or set the keep-folder or keep-account Setting in user state. Then run this command again.\n",
      },
    });
  } finally {
    rmSync(studio.home, { recursive: true });
  }
});

test("a user Layer that is a folder is refused with a replace-it repair, not thrown", () => {
  const home = testFolder("keep-wiring-");
  const where = join(home, "settings.json");
  try {
    mkdirSync(where);
    const adapter = driveKeepFor(home, foundAt("/made-up/bin/gog"));
    const made =
      adapter.kind === "per-run" ? adapter.make(refuseAll) : undefined;
    expect(made).toEqual({
      ok: false,
      cause: `The user Layer at ${where} cannot be read (not-regular)`,
      repair: `Replace ${where} with a regular file (not a link or a folder), then run this command again.`,
    });
  } finally {
    rmSync(home, { recursive: true });
  }
});

test("a gog answer whose process group did not end is refused, not read as finished", async () => {
  const home = testFolder("keep-wiring-");
  try {
    writeFileSync(join(home, "settings.json"), bothSettings);
    const adapter = driveKeepFor(home, foundAt("/made-up/bin/gog"));
    if (adapter.kind !== "per-run") throw new Error("not per-run");
    const lingering = () =>
      Promise.resolve({
        kind: "ran" as const,
        stdout: JSON.stringify({
          file: {
            id: keepFolder,
            name: "made-up keep folder",
            mimeType: "application/vnd.google-apps.folder",
          },
        }),
        stderr: "",
        exitCode: 0,
        terminationConfirmed: false,
        outputTruncated: false,
      });
    const made = adapter.make({ inspect: lingering, write: lingering });
    if (!made.ok) throw new Error(made.cause);
    expect(await made.value.ready()).toMatchObject({
      kind: "refused",
      cause:
        "The Keep Port cannot reach Drive (gog did not finish, or wrote more than the Keep Port reads: gog left a process running after it exited, so the Keep Port cannot trust its answer)",
    });
  } finally {
    rmSync(home, { recursive: true });
  }
});

test("staging that fails part-way removes its temporary folder", async () => {
  const home = testFolder("keep-wiring-");
  try {
    writeFileSync(join(home, "settings.json"), bothSettings);
    const adapter = driveKeepFor(home, foundAt("/made-up/bin/gog"));
    if (adapter.kind !== "per-run") throw new Error("not per-run");
    const made = adapter.make(programsOver(new RecordedDrive(), []));
    if (!made.ok) throw new Error(made.cause);
    const copy = keepCopyFor({
      artifact: "art-run-clash",
      audio: new TextEncoder().encode("made-up audio bytes"),
      sourceText: "# Made up\n",
      provenance: {},
    });
    const staging = testFolder("keep-staging-");
    const outer = process.env.TMPDIR;
    delete process.env.TMPDIR;
    const before = process.env.TMPDIR;
    process.env.TMPDIR = staging;
    const clash = {
      ...copy,
      files: [{ path: "data", bytes: new Uint8Array([1]) }, ...copy.files],
    };
    const refused = await made.value
      .put(clash)
      .then(
        () => "kept",
        (error: unknown) => (error instanceof Error ? error.name : "thrown"),
      )
      .finally(() => {
        if (before === undefined) delete process.env.TMPDIR;
        else process.env.TMPDIR = before;
      });
    const restoredAbsent = !Object.hasOwn(process.env, "TMPDIR");
    if (outer !== undefined) process.env.TMPDIR = outer;
    expect({ refused, left: readdirSync(staging), restoredAbsent }).toEqual({
      refused: "Error",
      left: [],
      restoredAbsent: true,
    });
  } finally {
    rmSync(home, { recursive: true });
  }
});

test("artifact promote runs the Keep Port's Drive writes through the kernel's programs add-on inside the keep.copy effect", async () => {
  const drive = new RecordedDrive();
  const cat = boundary.path("/bin/cat");
  let written = 0;
  const studio = skeleton({
    keepAdapter: () => ({
      kind: "per-run",
      module: "drive",
      settings: () => [],
      make: (programs) => ({
        ok: true,
        value: new DriveKeep({
          folder: keepFolder,
          account: { ok: true, value: "made-up@example.com" },
          gog: drive.gog,
          write: async (args) => {
            const answer = await drive.write(args);
            const echoed = await programs.write({
              executable: cat,
              args: [],
              input: new TextEncoder().encode(answer.stdout),
              timeoutMilliseconds: 10_000,
              outputLimitBytes: 1_048_576,
              shutdownMilliseconds: 1_000,
            });
            written += 1;
            if (echoed.kind !== "ran") throw new Error(echoed.message);
            return { ...answer, stdout: echoed.stdout };
          },
          stage: drive.stage,
        }),
      }),
    }),
  });
  try {
    const key = await makePreview(studio, "run-effect");
    expect(await studio.run(["artifact", "promote", key])).toMatchObject({
      causeCode: "SUCCESS_COMPLETED",
    });
    const admitted = readdirSync(studio.stateRoot, { recursive: true })
      .map((name) => join(studio.stateRoot, String(name)))
      .filter((path) => statSync(path).isFile())
      .flatMap((path) =>
        readFileSync(path, "utf8")
          .split("\n")
          .filter(
            (line) =>
              line.includes('"delegate-admitted"') &&
              line.includes('"keep.copy"'),
          ),
      );
    expect({
      written,
      writes: drive.writes.length,
      admitted: admitted.length,
    }).toEqual({
      written: drive.writes.length,
      writes: 8,
      admitted: 8,
    });
  } finally {
    rmSync(studio.home, { recursive: true });
  }
});

test("artifact promote plan prints the keep-folder and keep-account Settings with their user Layer, or why each is unset", async () => {
  const studio = skeleton({
    keepAdapter: (stateRoot) => driveKeepFor(stateRoot, foundAt(null)),
  });
  try {
    const key = await makePreview(studio, "run-plan-keep");
    const plan = async (): Promise<unknown> => {
      const { data } = await studio.run(["artifact", "promote", "plan", key]);
      return typeof data === "object" && data !== null
        ? Object.getOwnPropertyDescriptor(data, "keepSettings")?.value
        : undefined;
    };
    const where = join(studio.stateRoot, "settings.json");
    const unset: unknown = await plan();
    writeFileSync(where, bothSettings);
    expect({ unset, set: await plan() }).toEqual({
      unset: [
        {
          name: "keep-folder",
          layer: "user",
          refused: `The keep-folder Setting is not set in the user Layer at ${where}. Write { "keep-folder": "<the ID of a Drive folder you own>" } to ${where}, then run this command again.`,
        },
        {
          name: "keep-account",
          layer: "user",
          refused: `The keep-account Setting is not set in the user Layer at ${where}. Add { "keep-account": "<the Google account that owns the keep-folder>" } to ${where}, then run this command again.`,
        },
      ],
      set: [
        { name: "keep-folder", value: keepFolder, layer: "user", from: where },
        {
          name: "keep-account",
          value: madeUpAccount,
          layer: "user",
          from: where,
        },
      ],
    });
  } finally {
    rmSync(studio.home, { recursive: true });
  }
});
