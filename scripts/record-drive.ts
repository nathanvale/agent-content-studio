import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { writeRootedFile } from "agent-cli-kernel/rooted-file";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { ProgramRequest, ProgramResult } from "agent-cli-kernel";
import { driveKeepFor } from "../src/commands/keep-wiring.ts";
import { keepCopyFor } from "../src/keep/rules.ts";
import { fieldOf } from "../src/pack/rules.ts";
import { runChildAndWait } from "./process-runner.ts";
import { refusalDocsUrl, refusalLine, runEntry } from "./refusal-entry.ts";

const usage =
  "Usage: bun run record:drive --scratch-folder <Drive folder ID> --account <gog account>. The folder must be a scratch folder: this uploads one made-up BagIt bag into it.";

type Output = {
  readonly args: readonly string[];
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly synthesized?: string;
};

const docs = refusalDocsUrl({ page: "record-drive" });

function refused(cause: string, repair: string): Error {
  return new Error(refusalLine({ cause, repair, docs }));
}

const fixtureRoot = join(import.meta.dir, "../tests/fixtures/gog");
const emailPattern =
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const longToken = /[A-Za-z0-9_-]{25,}/g;
const privatePath = /\/(?:Users|home|private|var\/folders)\/[^/\s"]+/g;
const tokenPrefix = /ya29\.|1\/\/0/g;

const expectedExits: Readonly<Record<string, readonly number[]>> = {
  "get-folder": [0],
  "get-folder-read-only": [0],
  "get-file": [0],
  "get-missing": [5],
  "search-found": [0],
  "search-empty": [0, 3],
  mkdir: [0],
  upload: [0],
  rename: [0],
  "missing-account": [2],
  "signed-out": [4, 10],
  "rate-limited": [7],
};

function runGog(
  gog: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): Output {
  const ran = runChildAndWait([gog, ...args], {
    env,
    limitMilliseconds: 300_000,
    outputLimitBytes: 4_194_304,
  });
  if (ran.kind !== "exited")
    throw refused(
      `gog ${args.join(" ")} could not be read: ${ran.stream}`,
      "run this again; if it repeats, check gog from a terminal",
    );
  return {
    args,
    exitCode: ran.exitCode,
    stdout: ran.stdout,
    stderr: ran.stderr,
  };
}

function scrubMap(folder: string, work: string): Map<string, string> {
  return new Map([
    [folder, "made-up-keep-folder-01"],
    [realpathSync.native(work), "/made-up/staged"],
    [work, "/made-up/staged"],
    [realpathSync.native(tmpdir()), "/made-up/tmp"],
    [tmpdir(), "/made-up/tmp"],
    [homedir(), "/made-up/home"],
    ...(process.env.GOG_HOME === undefined || process.env.GOG_HOME === ""
      ? []
      : [[process.env.GOG_HOME, "/made-up/gog-home"] as const]),
  ]);
}

function outputName(output: Output): string | undefined {
  const [, verb] = output.args;
  const fields = output.args[output.args.indexOf("--fields") + 1] ?? "";
  if (output.exitCode === 3 && verb === "search") return "search-empty";
  if (output.exitCode !== 0) return undefined;
  if (verb === "get") {
    if (fields.includes("md5Checksum")) return "get-file";
    if (fields.includes("capabilities/canAddChildren")) return "get-folder";
    return undefined;
  }
  if (verb === "search")
    return output.stdout.includes('"id"') ? "search-found" : "search-empty";
  if (verb === "mkdir" || verb === "upload" || verb === "rename") return verb;
  return undefined;
}

const idKeys = new Set([
  "id",
  "driveId",
  "teamDriveId",
  "resourceKey",
  "permissionId",
  "folderId",
  "fileId",
  "parents",
]);
const personKeys: ReadonlyMap<string, string> = new Map([
  ["displayName", "made-up person"],
  ["photoLink", "https://made-up.example/photo"],
]);

function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return undefined;
  }
}

function privateFields(
  value: unknown,
  found: { ids: Set<string>; people: Map<string, string> },
  key = "",
): void {
  if (typeof value === "string") {
    if (idKeys.has(key)) found.ids.add(value);
    const stand = personKeys.get(key);
    if (stand !== undefined) found.people.set(value, stand);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) privateFields(item, found, key);
    return;
  }
  if (typeof value === "object" && value !== null)
    for (const [name, item] of Object.entries(value))
      privateFields(item, found, name);
}

function idLike(text: string): string[] {
  return [...text.matchAll(longToken)]
    .map(([found]) => found)
    .filter(
      (found) => !/^[0-9a-f]+$/.test(found) && !found.startsWith("made-up"),
    );
}

function scrubbed(
  outputs: Readonly<Record<string, Output>>,
  known: ReadonlyMap<string, string>,
): Record<string, Output> {
  const names = new Map(known);
  const madeUp = new Set(known.keys());
  const found = {
    ids: new Set<string>(),
    people: new Map<string, string>(),
  };
  for (const output of Object.values(outputs)) {
    privateFields(jsonOf(output.stdout), found);
    for (const text of [...output.args, output.stdout, output.stderr])
      for (const id of idLike(text)) found.ids.add(id);
  }
  for (const id of found.ids)
    if (id !== "" && !madeUp.has(id) && !id.startsWith("made-up"))
      names.set(
        id,
        names.get(id) ??
          `made-up-id-${String(names.size + 1).padStart(2, "0")}`,
      );
  for (const [person, stand] of found.people) {
    names.set(JSON.stringify(person), JSON.stringify(stand));
    names.set(person, stand);
  }
  const ordered = [...names].sort(
    ([left], [right]) => right.length - left.length,
  );
  const scrub = (text: string) => {
    let clean = text;
    for (const [real, replacement] of ordered)
      clean = clean.replaceAll(real, replacement);
    return clean.replaceAll(emailPattern, "<account>");
  };
  return Object.fromEntries(
    Object.entries(outputs).map(([name, output]) => [
      name,
      {
        ...output,
        args: output.args.map(scrub),
        stdout: scrub(output.stdout),
        stderr: scrub(output.stderr),
      },
    ]),
  );
}

type LeakKind = "email" | "Drive ID pattern" | "private path" | "token prefix";

function leaksOf(text: string): { kind: LeakKind; value: string }[] {
  const all = (pattern: RegExp, kind: LeakKind) =>
    [...text.matchAll(pattern)].map(([value]) => ({ kind, value }));
  return [
    ...all(emailPattern, "email"),
    ...idLike(text).map((value) => ({
      kind: "Drive ID pattern" as const,
      value,
    })),
    ...all(privatePath, "private path"),
    ...all(tokenPrefix, "token prefix"),
  ];
}

function leaksIn(text: string): string[] {
  return leaksOf(text).map(({ kind, value }) => `${kind} ${value}`);
}

function leakPlaces(outputs: Readonly<Record<string, Output>>): string[] {
  return Object.entries(outputs).flatMap(([name, output]) =>
    (
      [
        ["args", output.args.join(" ")],
        ["stdout", output.stdout],
        ["stderr", output.stderr],
      ] as const
    ).flatMap(([field, text]) =>
      leaksOf(text).map(({ kind }) => `${kind} in ${name}.${field}`),
    ),
  );
}

function exitProblems(outputs: Readonly<Record<string, unknown>>): string[] {
  return Object.entries(expectedExits).flatMap(([name, exits]) => {
    const output = outputs[name];
    const exitCode: unknown =
      typeof output === "object" && output !== null
        ? Object.getOwnPropertyDescriptor(output, "exitCode")?.value
        : undefined;
    if (output === undefined) return [`gog gave no ${name} output`];
    return typeof exitCode === "number" && exits.includes(exitCode)
      ? []
      : [
          `the ${name} output exited ${String(exitCode)}, not ${exits.join(" or ")}`,
        ];
  });
}

export const recordDrive = {
  leaksIn,
  leakPlaces,
  scrubbed,
  scrubMap,
  exitProblems,
};

function writeOrRefuse(root: string, path: string, text: string): void {
  const full = join(root, path);
  const written = writeRootedFile(root, path, new TextEncoder().encode(text));
  switch (written.kind) {
    case "written":
      return;
    case "missing":
      throw refused(
        `${full} has no folder to write into`,
        "Restore tests/fixtures/gog, then run bun run record:drive again.",
      );
    case "refused":
      throw refused(
        written.message,
        `Replace ${full} with a plain file in a plain folder, then run bun run record:drive again.`,
      );
    case "failed":
      throw refused(
        written.message,
        `${full} is unchanged; free disk space or fix its permissions, then run bun run record:drive again.`,
      );
    case "unconfirmed":
      throw refused(
        written.message,
        `${full} may already hold new bytes; check it with git diff, then run bun run record:drive again.`,
      );
    default: {
      const unhandled: never = written;
      return unhandled;
    }
  }
}

function readOnlyFolderOutput(folderOutput: Output | undefined): Output {
  if (folderOutput === undefined)
    throw refused(
      "The recording has no get-folder output to derive get-folder-read-only from",
      "Run bun run record:drive again against a scratch folder this account can write.",
    );
  const folderJson: unknown = JSON.parse(folderOutput.stdout);
  const folderFile = fieldOf(folderJson, "file");
  if (
    typeof folderFile !== "object" ||
    folderFile === null ||
    fieldOf(fieldOf(folderFile, "capabilities"), "canAddChildren") !== true
  )
    throw refused(
      "The recorded get-folder output does not show capabilities.canAddChildren as true",
      "Record against a scratch folder this account can write, then run bun run record:drive again.",
    );
  return {
    ...folderOutput,
    stdout: `${JSON.stringify({ file: { ...folderFile, capabilities: {} } }, null, 2)}\n`,
    synthesized:
      "Derived from the recorded get-folder output with capabilities emptied, which is how gog 0.48.1 prints canAddChildren false (it drops a nested false); recording a read-only folder would need a second Drive account.",
  };
}

async function record(): Promise<number> {
  const { values } = parseArgs({
    options: {
      "scratch-folder": { type: "string" },
      account: { type: "string" },
    },
    strict: true,
  });
  const folder = values["scratch-folder"];
  if (folder === undefined || !/^[A-Za-z0-9_-]{10,128}$/.test(folder))
    throw refused(
      "--scratch-folder is missing or not a Drive folder ID",
      usage,
    );
  const gog = Bun.which("gog");
  if (gog === null)
    throw refused("gog is not on PATH", "install gog, then run this again");
  const version = /v?(\d+\.\d+\.\d+)/.exec(
    runGog(gog, ["--version"]).stdout,
  )?.[1];
  if (version === undefined)
    throw refused("gog --version named no version", "install a released gog");
  const chosen = values.account;
  if (chosen === undefined || !/^[^\s@]+@[^\s@]+$/.test(chosen))
    throw refused("--account is missing or not a gog account", usage);
  const account = ["--account", chosen];
  const work = mkdtempSync(join(tmpdir(), "record-drive-"));
  const outputs: Record<string, Output> = {};
  const keep = (output: Output) => {
    const name = outputName(output);
    if (name !== undefined && outputs[name] === undefined)
      outputs[name] = output;
  };
  try {
    writeOrRefuse(
      work,
      "settings.json",
      JSON.stringify({ "keep-folder": folder, "keep-account": chosen }),
    );
    const adapter = driveKeepFor(work, () =>
      Promise.resolve({ kind: "found", path: gog }),
    );
    if (adapter.kind !== "per-run")
      throw refused(
        "The drive Keep Adapter is not per-run",
        "restore driveKeepFor in src/commands/keep-wiring.ts",
      );
    const run = (request: ProgramRequest): Promise<ProgramResult> => {
      const ran = runGog(gog, request.args);
      const args =
        request.args[0] === "--account" ? request.args.slice(2) : request.args;
      keep({ ...ran, args });
      return Promise.resolve({
        kind: "ran",
        stdout: ran.stdout,
        stderr: ran.stderr,
        exitCode: ran.exitCode,
        terminationConfirmed: true,
        outputTruncated: false,
      });
    };
    const made = adapter.make({ inspect: run, write: run });
    if (!made.ok) throw refused(made.cause, made.repair);
    const ready = await made.value.ready();
    if (ready.kind !== "ready") throw refused(ready.cause, ready.repair);
    outputs["get-folder-read-only"] = readOnlyFolderOutput(
      outputs["get-folder"],
    );
    const copy = keepCopyFor({
      kind: "audio-overview",
      artifact: `art-record-${crypto.randomUUID().slice(0, 8)}`,
      bytes: new TextEncoder().encode(
        "made-up audio bytes for a gog recording\n",
      ),
      sourceText:
        "# A made-up note\n\nRecorded for the drive Keep Adapter fixtures.\n",
      provenance: { sourceName: "made-up.md", studio: "made-up" },
    });
    await made.value.put(copy);
    await made.value.put(copy);
    await made.value.find({ ...copy, contentHash: "0".repeat(64) });
    const missingArgs = [
      "drive",
      "get",
      "made-up-missing-01",
      "--fields",
      "id,name,mimeType",
      "--json",
      "--no-input",
    ];
    outputs["get-missing"] = {
      ...runGog(gog, [...account, ...missingArgs]),
      args: missingArgs,
    };
    const signedOutHome = join(work, "empty-gog-home");
    mkdirSync(signedOutHome);
    const signedOutArgs = [
      "drive",
      "get",
      folder,
      "--fields",
      "id,name,mimeType",
      "--json",
      "--no-input",
    ];
    outputs["signed-out"] = {
      ...runGog(gog, ["--home", signedOutHome, ...account, ...signedOutArgs]),
      args: signedOutArgs,
    };
    const noDefault = Object.fromEntries(
      Object.entries(process.env).filter(([name]) => name !== "GOG_ACCOUNT"),
    );
    outputs["missing-account"] = {
      ...runGog(gog, signedOutArgs, noDefault),
      args: signedOutArgs,
    };
    outputs["rate-limited"] = {
      args: [
        "drive",
        "upload",
        "/made-up/staged/data/audio.m4a",
        "--parent",
        folder,
        "--name",
        "audio.m4a",
        "--json",
        "--no-input",
      ],
      exitCode: 7,
      stdout: "",
      stderr:
        "Error: googleapi: Error 429: Rate Limit Exceeded, rateLimitExceeded\n",
      synthesized:
        "gog documents exit 7 for a rate limit; Drive cannot be made to rate limit on demand, so this output keeps the documented exit code.",
    };
    const problems = exitProblems(outputs);
    if (problems.length > 0)
      throw refused(
        `gog did not answer as expected: ${problems.join("; ")}`,
        "run this again against an empty scratch folder, and check that gog is signed in",
      );
    const clean = scrubbed(outputs, scrubMap(folder, work));
    const fixture = {
      provisional: false,
      gog: version,
      recordedBy: "scripts/record-drive.ts",
      outputs: clean,
    };
    const text = `${JSON.stringify(fixture, null, 2)}\n`;
    const found = leaksIn(text);
    if (found.length > 0) {
      const places = leakPlaces(clean);
      throw refused(
        `The scrubbed fixture still holds ${String(found.length)} private value(s), so nothing was written: ${places.length > 0 ? places.join("; ") : "outside the gog outputs"}`,
        "extend the scrub in scripts/record-drive.ts, then run this again",
      );
    }
    mkdirSync(join(fixtureRoot, version), { recursive: true });
    writeOrRefuse(fixtureRoot, join(version, "drive.json"), text);
    process.stdout.write(
      `Wrote tests/fixtures/gog/${version}/drive.json. Move the Drive folder named ${copy.contentHash} in the scratch folder to the trash.\n`,
    );
    return 0;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (import.meta.main)
  await runEntry(
    {
      check: "record:drive",
      repair: usage,
      docs,
      causeWithRepair: "as-is",
    },
    record,
  );
