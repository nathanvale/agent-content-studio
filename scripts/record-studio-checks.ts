import { join } from "node:path";
import { readRootedFile, writeRootedFile } from "agent-cli-kernel/rooted-file";
import { parseStrictJson } from "../src/shared/strict-text.ts";
import { runChildAndWait } from "./process-runner.ts";
import { refusalDocsUrl, refusalLine, runEntry } from "./refusal-entry.ts";

type Output = {
  readonly args: readonly string[];
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
};

type Ran = Output & { readonly timedOut: boolean };

type Host = {
  readonly env: NodeJS.ProcessEnv;
  readonly nlm: string | null;
  readonly fixtures: string;
  readonly say: (text: string) => void;
  readonly limitMilliseconds?: number;
};

const docs = refusalDocsUrl({ page: "record-studio-checks" });
const fixtureFile = "sign-in-0.20.3.json";
const nlmVersion = "0.20.3";
const studioAccount = "studio@example.com";
const studioProfile = "default";
const sessionCheck = ["login", "--check"] as const;

const emailPattern =
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const longToken = /[A-Za-z0-9_-]{25,}/g;
const privatePath = /\/(?:Users|home|private|var\/folders)\/[^/\s"]+/g;
const profileLine =
  /^(\s*(?:Profile: |Checking credentials for profile: ))(.+?)(\.\.\.)?$/gm;

function refused(cause: string, repair: string): Error {
  return new Error(refusalLine({ cause, repair, docs }));
}

function wordLike(found: string): boolean {
  return (
    found.startsWith("made-up") ||
    /^[a-z]+(?:_[a-z]+)+$/.test(found) ||
    /^[A-Z]+(?:_[A-Z]+)+$/.test(found)
  );
}

function profilesIn(text: string): string[] {
  return [...text.matchAll(profileLine)].flatMap(([, , name]) =>
    name === undefined || name === studioProfile ? [] : [name],
  );
}

function leaksIn(
  text: string,
  privateValues: readonly string[] = [],
): string[] {
  const lower = text.toLowerCase();
  const kinds: readonly (readonly [
    RegExp,
    string,
    (found: string) => boolean,
  ])[] = [
    [emailPattern, "email", (found) => found === studioAccount],
    [longToken, "long token", wordLike],
    [privatePath, "private path", () => false],
  ];
  const patterned = kinds.flatMap(([pattern, kind, allowed]) =>
    (text.match(pattern) ?? []).flatMap((found) =>
      allowed(found) ? [] : [kind],
    ),
  );
  const named = privateValues.flatMap((value) =>
    lower.includes(value.toLowerCase()) ? ["account or profile value"] : [],
  );
  return [...patterned, ...named];
}

function scrubbed(
  output: Output,
  ids: Map<string, string> = new Map(),
): Output {
  const scrub = (text: string) =>
    text
      .replaceAll(
        profileLine,
        (_line, lead: string, _name, dots?: string) =>
          `${lead}${studioProfile}${dots ?? ""}`,
      )
      .replaceAll(emailPattern, () => studioAccount)
      .replaceAll(privatePath, "/made-up")
      .replaceAll(longToken, (token) => {
        if (wordLike(token)) return token;
        const stand =
          ids.get(token) ??
          `made-up-id-${String(ids.size + 1).padStart(2, "0")}`;
        ids.set(token, stand);
        return stand;
      });
  return {
    args: output.args.map(scrub),
    exitCode: output.exitCode,
    stdout: scrub(output.stdout),
    stderr: scrub(output.stderr),
  };
}

function runNlm(
  nlm: string,
  env: NodeJS.ProcessEnv,
  limitMilliseconds: number,
): Ran {
  const args = [...sessionCheck];
  const ran = runChildAndWait([nlm, ...args], {
    env: { ...env, NOTEBOOKLM_DISABLE_HEADLESS_REFRESH: "1" },
    limitMilliseconds,
    outputLimitBytes: 1_048_576,
  });
  return ran.kind === "exited"
    ? {
        args,
        exitCode: ran.exitCode,
        stdout: ran.stdout,
        stderr: ran.stderr,
        timedOut: ran.timedOut,
      }
    : { args, exitCode: null, stdout: "", stderr: "", timedOut: false };
}

const answerReasons: readonly (readonly [string, string])[] = [
  ["Credentials have expired", "expired sign-in"],
  ["Authentication expired", "expired sign-in"],
  ["No saved credentials found", "no saved sign-in"],
  ["Profile not found", "no NotebookLM profile"],
  ["Could not verify NotebookLM credentials", "could not verify the sign-in"],
];

function reasonOf(output: Output): string {
  const flat = output.stdout.replaceAll(/\s+/g, " ");
  const found = answerReasons.find(([answer]) => flat.includes(answer));
  return found === undefined || output.exitCode !== 2
    ? "no sign-in answer"
    : found[1];
}

function fixtureIn(folder: string): Record<string, unknown> {
  const read = readRootedFile(folder, fixtureFile, 1_048_576);
  const parsed = read.kind === "read" ? parseStrictJson(read.bytes) : undefined;
  if (parsed?.kind !== "ok" || typeof parsed.value !== "object")
    throw refused(
      `${fixtureFile} is not a readable JSON fixture`,
      "restore tests/fixtures/studio-checks, then run this again",
    );
  return Object.fromEntries(Object.entries(parsed.value ?? {}));
}

function signedIn(output: Output): boolean {
  return (
    output.exitCode === 0 &&
    output.stdout.replaceAll(/\s+/g, " ").includes("Authentication valid")
  );
}

const host: Host = {
  env: process.env,
  nlm: Bun.which("nlm"),
  fixtures: join(import.meta.dir, "../tests/fixtures/studio-checks"),
  say: process.stdout.write.bind(process.stdout),
};

function record(on: Host = host): number {
  if (on.nlm === null)
    throw refused(
      "nlm is missing from PATH",
      `install notebooklm-mcp-cli ${nlmVersion}, then run this again`,
    );
  const limit = on.limitMilliseconds ?? 60_000;
  const raw = runNlm(on.nlm, on.env, limit);
  if (raw.timedOut)
    throw refused(
      `nlm login --check did not finish within the recorder's ${String(limit / 1000)}-second time limit, so nothing was written`,
      "check that this Mac is online, then run this again",
    );
  const privateValues = [
    ...new Set([
      ...(raw.stdout.match(emailPattern) ?? []),
      ...profilesIn(raw.stdout),
    ]),
  ].filter((value) => value !== studioAccount);
  const output = scrubbed(raw);
  if (!signedIn(output))
    throw refused(
      `nlm login --check did not report signed in (exit ${String(output.exitCode)}: ${reasonOf(output)}), so nothing was written`,
      "sign in to NotebookLM yourself, then run this again; this recorder never signs in",
    );
  const leaks = leaksIn(JSON.stringify(output), privateValues);
  if (leaks.length > 0)
    throw refused(
      `The scrubbed output still holds ${String(leaks.length)} private value(s) (${[...new Set(leaks)].join(", ")}), so nothing was written`,
      "extend the scrub in scripts/record-studio-checks.ts, then run this again",
    );
  const fixture = fixtureIn(on.fixtures);
  const outputs: unknown = fixture.outputs;
  if (typeof outputs !== "object" || outputs === null)
    throw refused(
      `${fixtureFile} has no outputs to record into`,
      "restore tests/fixtures/studio-checks, then run this again",
    );
  const today = new Date().toISOString().slice(0, 10);
  Reflect.set(outputs, "signed-in", {
    recorded: true,
    source: `Recorded from nlm ${nlmVersion} by scripts/record-studio-checks.ts on ${today} with NOTEBOOKLM_DISABLE_HEADLESS_REFRESH=1, then scrubbed: the account is ${studioAccount}, the NotebookLM profile is ${studioProfile}, and private paths and long tokens are made up.`,
    ...output,
  });
  const written = writeRootedFile(
    on.fixtures,
    fixtureFile,
    new TextEncoder().encode(`${JSON.stringify(fixture, null, 2)}\n`),
  );
  if (written.kind !== "written")
    throw refused(
      `${fixtureFile} was not written (${written.kind})`,
      "check it with git diff, then run this again",
    );
  on.say(
    `Recorded signed-in into tests/fixtures/studio-checks/${fixtureFile}.\n`,
  );
  return 0;
}

export const recordStudioChecks = {
  sessionCheck,
  scrubbed,
  leaksIn,
  record,
};

if (import.meta.main)
  await runEntry(
    {
      check: "record:studio-checks",
      repair: "run bun run record:studio-checks again",
      docs,
      causeWithRepair: "as-is",
    },
    record,
  );
