import { readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { readRootedFile, writeRootedFile } from "agent-cli-kernel/rooted-file";
import { xdgBaseFolder } from "agent-cli-kernel/xdg-base";
import { parseStrictJson } from "../src/catalogue/strict-text.ts";
import { keepSettingsFromState } from "../src/commands/keep-settings.ts";
import { runChildAndWait } from "./process-runner.ts";
import { refusalDocsUrl, refusalLine, runEntry } from "./refusal-entry.ts";

type Output = {
  readonly args: readonly string[];
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
};

type Real = { readonly account: string; readonly folder: string };

const docs = refusalDocsUrl({ page: "record-keep-checks" });
const fixtureFolder = join(
  import.meta.dir,
  "../tests/fixtures/keep-checks/gog-0.48.1",
);
const gogVersion = "0.48.1";
const keepAccount = "keep@example.com";
const otherAccount = "other@example.com";
const keepFolder = "made-up-keep-folder-01";
const quiet = ["--json", "--no-input"];

const emailPattern =
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const longToken = /[A-Za-z0-9_-]{25,}/g;
const privatePath = /\/(?:Users|home|private|var\/folders)\/[^/\s"]+/g;
const tokenPrefix = /ya29\.|1\/\/0/g;

function refused(cause: string, repair: string): Error {
  return new Error(refusalLine({ cause, repair, docs }));
}

function folderGet(account: string, folder: string): string[] {
  return [
    "--account",
    account,
    "drive",
    "get",
    folder,
    "--fields",
    "id,name,mimeType,capabilities/canAddChildren",
    ...quiet,
  ];
}

function cases(real: Real) {
  return [
    {
      name: "auth-status",
      file: "google-client.json",
      exits: [0],
      args: ["--account", real.account, "auth", "status", ...quiet],
    },
    {
      name: "auth-credentials-list",
      file: "google-client.json",
      exits: [0],
      args: ["auth", "credentials", "list", ...quiet],
    },
    {
      name: "auth-list",
      file: "sign-ins.json",
      exits: [0],
      args: ["auth", "list", ...quiet],
    },
    {
      name: "auth-list-check",
      file: "sign-in-check.json",
      exits: [0],
      args: ["auth", "list", "--check", "--timeout", "10000ms", ...quiet],
    },
    {
      name: "drive-get-folder",
      file: "folder.json",
      exits: [0],
      args: folderGet(real.account, real.folder),
    },
    {
      name: "drive-get-missing",
      file: "folder.json",
      exits: [5],
      args: folderGet(real.account, keepFolder),
    },
    {
      name: "drive-get-other-account",
      file: "folder.json",
      exits: [4, 10],
      args: folderGet(otherAccount, real.folder),
    },
  ] as const;
}

function wordLike(found: string): boolean {
  return (
    found.startsWith("made-up") ||
    /^[0-9a-f]+$/.test(found) ||
    /^[a-z]+(?:_[a-z]+)+$/.test(found) ||
    /^[a-z]+(?:[A-Z][a-z]+)+$/.test(found)
  );
}

function leaksIn(text: string): string[] {
  const all = (
    pattern: RegExp,
    kind: string,
    allowed: (found: string) => boolean,
  ) =>
    [...text.matchAll(pattern)]
      .map(([found]) => found)
      .filter((found) => !allowed(found))
      .map((found) => `${kind} ${found}`);
  return [
    ...all(emailPattern, "email", (found) =>
      [keepAccount, otherAccount].includes(found),
    ),
    ...all(longToken, "long ID", wordLike),
    ...all(privatePath, "private path", () => false),
    ...all(tokenPrefix, "token prefix", () => false),
  ];
}

const goEscaped = (json: string) =>
  json
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026");

function jsonOf(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return undefined;
  }
}

const standIns: Readonly<
  Record<string, (value: string, count: string) => string | undefined>
> = {
  name: () => "made-up keep folder",
  subject: (_value, count) => `made-up-subject-${count}`,
  client: (value) => (value === "default" ? undefined : "made-up-client"),
  id: (_value, count) => `made-up-id-${count}`,
  parents: (_value, count) => `made-up-id-${count}`,
};

function privateValues(
  value: unknown,
  found: Map<string, string>,
  key = "",
): void {
  if (Array.isArray(value) || (typeof value === "object" && value !== null)) {
    for (const [name, item] of Object.entries(value))
      privateValues(item, found, Array.isArray(value) ? key : name);
    return;
  }
  const standIn = standIns[key];
  if (typeof value !== "string" || standIn === undefined) return;
  if (value.startsWith("made-up") || found.has(value)) return;
  const stand = standIn(value, String(found.size + 1).padStart(2, "0"));
  if (stand !== undefined) found.set(value, stand);
}

function scrubbed(output: Output, real: Real): Output {
  const found = new Map<string, string>();
  privateValues(jsonOf(output.stdout), found);
  const named = (text: string) =>
    text
      .replaceAll(new RegExp(escaped(real.account), "gi"), keepAccount)
      .replaceAll(new RegExp(escaped(real.folder), "gi"), keepFolder);
  const quoted = [...found]
    .filter(([value]) => value !== real.folder)
    .flatMap(([value, stand]) => [
      [goEscaped(JSON.stringify(value)), JSON.stringify(stand)],
      [JSON.stringify(value), JSON.stringify(stand)],
    ])
    .sort(([left = ""], [right = ""]) => right.length - left.length);
  const ids = new Map<string, string>();
  const scrub = (text: string) => {
    let clean = named(text);
    for (const [value = "", stand = ""] of quoted)
      clean = clean.replaceAll(value, stand);
    return clean
      .replaceAll(emailPattern, (email) =>
        email === keepAccount ? email : otherAccount,
      )
      .replaceAll(privatePath, "/made-up")
      .replaceAll(tokenPrefix, "")
      .replaceAll(longToken, (token) => {
        if (wordLike(token)) return token;
        const stand =
          ids.get(token) ??
          `made-up-id-${String(found.size + ids.size + 1).padStart(2, "0")}`;
        ids.set(token, stand);
        return stand;
      });
  };
  return {
    args: output.args.map(scrub),
    exitCode: output.exitCode,
    stdout: scrub(output.stdout),
    stderr: scrub(output.stderr),
  };
}

function escaped(text: string): string {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

type Host = {
  readonly env: NodeJS.ProcessEnv;
  readonly gog: string | null;
  readonly fixtures: string;
  readonly say: (text: string) => void;
};

const host: Host = {
  env: process.env,
  gog: Bun.which("gog"),
  fixtures: fixtureFolder,
  say: process.stdout.write.bind(process.stdout),
};

function runGog(
  gog: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
): Output {
  const ran = runChildAndWait([gog, ...args], {
    env,
    limitMilliseconds: 60_000,
    outputLimitBytes: 4_194_304,
  });
  return ran.kind === "exited"
    ? { args, exitCode: ran.exitCode, stdout: ran.stdout, stderr: ran.stderr }
    : { args, exitCode: null, stdout: "", stderr: "" };
}

function fixtureIn(folder: string, file: string): Record<string, unknown> {
  const read = readRootedFile(folder, file, 1_048_576);
  const parsed = read.kind === "read" ? parseStrictJson(read.bytes) : undefined;
  if (parsed?.kind !== "ok" || typeof parsed.value !== "object")
    throw refused(
      `${file} is not a readable JSON fixture`,
      "restore tests/fixtures/keep-checks, then run this again",
    );
  return Object.fromEntries(Object.entries(parsed.value ?? {}));
}

function writeFixture(
  folder: string,
  file: string,
  fixture: Record<string, unknown>,
): void {
  const written = writeRootedFile(
    folder,
    file,
    new TextEncoder().encode(`${JSON.stringify(fixture, null, 2)}\n`),
  );
  if (written.kind !== "written")
    throw refused(
      `${file} was not written (${written.kind})`,
      "check it with git diff, then run this again",
    );
}

function realSettings(env: NodeJS.ProcessEnv): Real {
  const stateHome =
    xdgBaseFolder(env, "state") ?? join(homedir(), ".local", "state");
  const [folder, account] = keepSettingsFromState(
    join(stateHome, "agent-content-studio"),
  );
  if (!folder.ok || !account.ok)
    throw refused(
      "the keep-account or keep-folder user Setting is not set",
      "run agent-content-studio setup, then run this again",
    );
  return { account: account.value.value, folder: folder.value.value };
}

type Recorded = ReturnType<typeof cases>[number] & { readonly output: Output };

function exitProblems(recorded: readonly Recorded[]): string[] {
  return recorded
    .filter(
      ({ exits, output }) => !exits.some((exit) => exit === output.exitCode),
    )
    .map(({ name, output }) => `${name} exited ${String(output.exitCode)}`);
}

function leakProblems(recorded: readonly Recorded[], real: Real): string[] {
  return recorded.flatMap(({ name, output }) => {
    const text = JSON.stringify(output);
    const lower = text.toLowerCase();
    return [
      ...leaksIn(text).map(
        ({ length }) => `${name}: a leak of ${String(length)} characters`,
      ),
      ...[real.account, real.folder]
        .filter((value) => lower.includes(value.toLowerCase()))
        .map(() => `${name}: a Setting value`),
    ];
  });
}

function record(on: Host = host): number {
  const gog = on.gog ?? "";
  const named =
    gog === "" ? undefined : runGog(gog, ["--version"], on.env).stdout;
  if (!named?.includes(`v${gogVersion} `))
    throw refused(
      `gog is missing from PATH or is not ${gogVersion}`,
      `install gog ${gogVersion}, or record into a new fixture folder`,
    );
  const real = realSettings(on.env);
  const recorded = cases(real).map((each) => ({
    ...each,
    output: scrubbed(runGog(gog, each.args, on.env), real),
  }));
  const wrongExits = exitProblems(recorded);
  if (wrongExits.length > 0)
    throw refused(
      `gog gave unexpected exits, so nothing was written: ${wrongExits.join("; ")}`,
      "check gog from a terminal, then run this again",
    );
  const leaks = leakProblems(recorded, real);
  if (leaks.length > 0)
    throw refused(
      `The scrubbed outputs still hold ${String(leaks.length)} private value(s), so nothing was written: ${leaks.join("; ")}`,
      "extend the scrub in scripts/record-keep-checks.ts, then run this again",
    );
  const today = new Date().toISOString().slice(0, 10);
  const files = new Map<string, Record<string, unknown>>(
    readdirSync(on.fixtures).map((file) => [
      file,
      fixtureIn(on.fixtures, file),
    ]),
  );
  for (const { name, file, output } of recorded) {
    const fixture = files.get(file);
    const outputs: unknown = fixture?.outputs;
    if (
      fixture === undefined ||
      typeof outputs !== "object" ||
      outputs === null
    )
      throw refused(
        `${file} has no outputs to record into`,
        "restore tests/fixtures/keep-checks, then run this again",
      );
    Reflect.set(outputs, name, {
      recorded: true,
      source: `Recorded from gog ${gogVersion} by scripts/record-keep-checks.ts on ${today}, then scrubbed: the account is keep@example.com, other accounts are other@example.com, the folder is made-up-keep-folder-01, and private paths, long IDs and names are made up.`,
      ...output,
    });
  }
  for (const [file, fixture] of files) writeFixture(on.fixtures, file, fixture);
  on.say(
    `Recorded ${recorded.map(({ name }) => name).join(", ")} into tests/fixtures/keep-checks/gog-${gogVersion}.\n`,
  );
  return 0;
}

export const recordKeepChecks = {
  cases,
  scrubbed,
  leaksIn,
  exitProblems,
  leakProblems,
  record,
};

if (import.meta.main)
  await runEntry(
    {
      check: "record:keep-checks",
      repair: "run bun run record:keep-checks again",
      docs,
      causeWithRepair: "as-is",
    },
    record,
  );
