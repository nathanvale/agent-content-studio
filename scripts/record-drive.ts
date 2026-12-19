import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { ProgramRequest, ProgramResult } from "agent-cli-kernel";
import { driveKeepFor } from "../src/commands/keep-wiring.ts";
import { keepCopyFor } from "../src/keep/rules.ts";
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
  ]);
}

function outputName(output: Output): string | undefined {
  const [, verb] = output.args;
  const fields = output.args[output.args.indexOf("--fields") + 1] ?? "";
  if (output.exitCode === 3 && verb === "search") return "search-empty";
  if (output.exitCode !== 0) return undefined;
  if (verb === "get")
    return fields.includes("md5Checksum") ? "get-file" : "get-folder";
  if (verb === "search")
    return output.stdout.includes('"id"') ? "search-found" : "search-empty";
  if (verb === "mkdir" || verb === "upload" || verb === "rename") return verb;
  return undefined;
}

function idsIn(text: string): string[] {
  return [...text.matchAll(/"id"\s*:\s*"([^"]+)"/g)].flatMap(([, id]) =>
    id === undefined ? [] : [id],
  );
}

function scrubbed(
  outputs: Readonly<Record<string, Output>>,
  known: ReadonlyMap<string, string>,
): Record<string, Output> {
  const names = new Map(known);
  for (const output of Object.values(outputs))
    for (const id of idsIn(output.stdout))
      if (!names.has(id))
        names.set(id, `made-up-id-${String(names.size + 1).padStart(2, "0")}`);
  const scrub = (text: string) => {
    let clean = text;
    for (const [real, madeUp] of names) clean = clean.replaceAll(real, madeUp);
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

function leaksIn(text: string): string[] {
  const driveIds = [...text.matchAll(longToken)]
    .map(([found]) => found)
    .filter(
      (found) => !/^[0-9a-f]+$/.test(found) && !found.startsWith("made-up"),
    );
  return [
    ...[...text.matchAll(emailPattern)].map(([found]) => `email ${found}`),
    ...driveIds.map((found) => `Drive ID pattern ${found}`),
    ...[...text.matchAll(privatePath)].map(
      ([found]) => `private path ${found}`,
    ),
    ...[...text.matchAll(tokenPrefix)].map(
      ([found]) => `token prefix ${found}`,
    ),
  ];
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

export const recordDrive = { leaksIn, scrubbed, scrubMap, exitProblems };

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
    writeFileSync(
      join(work, "settings.json"),
      JSON.stringify({ "keep-folder": folder, "keep-account": chosen }),
    );
    const adapter = driveKeepFor(work, gog);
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
    const copy = keepCopyFor({
      artifact: `art-record-${crypto.randomUUID().slice(0, 8)}`,
      audio: new TextEncoder().encode(
        "made-up audio bytes for a gog recording\n",
      ),
      sourceText:
        "# A made-up note\n\nRecorded for the drive Keep Adapter fixtures.\n",
      provenance: { sourceName: "made-up.md", studio: "made-up" },
    });
    await made.value.put(copy);
    await made.value.put(copy);
    await made.value.find("0".repeat(64));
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
    if (found.length > 0)
      throw refused(
        `The scrubbed fixture still holds ${String(found.length)} private value(s), so nothing was written`,
        "extend the scrub in scripts/record-drive.ts, then run this again",
      );
    mkdirSync(join(fixtureRoot, version), { recursive: true });
    writeFileSync(join(fixtureRoot, version, "drive.json"), text);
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
