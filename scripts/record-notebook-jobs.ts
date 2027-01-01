import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readRootedFile, writeRootedFile } from "agent-cli-kernel/rooted-file";
import {
  isPinned,
  jobsIn,
  madeIn,
  notebooksIn,
} from "../src/notebooklm/answers.ts";
import { nlmChanges } from "../src/commands/infographic-studio-wiring.ts";
import { programEnvironment } from "../src/commands/program-environment.ts";
import { nlmVersion } from "../src/notebooklm/jobs.ts";
import {
  parsePictureBytes,
  pictureByteLimit,
} from "../src/shared/picture-bytes.ts";
import { parseStrictJson } from "../src/shared/strict-text.ts";
import { runChildAndWait } from "./process-runner.ts";
import { recordStudioChecks } from "./record-studio-checks.ts";
import { refusalDocsUrl, refusalLine, runEntry } from "./refusal-entry.ts";

const { scrubbed, leaksIn } = recordStudioChecks;

type Output = Parameters<typeof scrubbed>[0];

type Host = {
  readonly env: NodeJS.ProcessEnv;
  readonly nlm: string | null;
  readonly fixtures: string;
  readonly say: (text: string) => void;
  readonly wait: (milliseconds: number) => void;
};

const docs = refusalDocsUrl({ page: "record-notebook-jobs" });
const recordedFile = `recorded-jobs-${nlmVersion}.json`;
const notebookName = "Content Studio made-up recording";
const note =
  "# Tides\n\nThis note is made up. Low tide shows the rock pools, and crabs hide under rocks.\n";
const pollMilliseconds = 15_000;
const pollLimit = 60;
const limitMilliseconds = 420_000;

function refused(cause: string, repair: string): Error {
  return new Error(refusalLine({ cause, repair, docs }));
}

const host: Host = {
  env: process.env,
  nlm: Bun.which("nlm"),
  fixtures: join(import.meta.dir, "../tests/fixtures/notebooklm"),
  say: process.stdout.write.bind(process.stdout),
  wait: Bun.sleepSync,
};

function nlmOn(on: Host, nlm: string) {
  return (...args: readonly string[]): Output => {
    const ran = runChildAndWait([nlm, ...args], {
      env: programEnvironment(on.env, nlmChanges),
      limitMilliseconds,
      outputLimitBytes: 4_194_304,
    });
    return ran.kind === "exited" && !ran.timedOut
      ? { args, exitCode: ran.exitCode, stdout: ran.stdout, stderr: ran.stderr }
      : { args, exitCode: null, stdout: "", stderr: "" };
  };
}

function onlyOurs(list: Output): Output {
  const ours = notebooksIn(list.stdout)?.filter(
    ({ title }) => title === notebookName,
  );
  return { ...list, stdout: `${JSON.stringify(ours ?? null, null, 2)}\n` };
}

function shapeOnly(output: Output): Output {
  const hidden = (key: string, value: unknown): unknown => {
    if (typeof value === "number") return 0;
    if (typeof value !== "string" || key === "window") return value;
    return key === "resets_at" ? value.replaceAll(/\d/g, "0") : "hidden";
  };
  const read = parseStrictJson(new TextEncoder().encode(output.stdout));
  const shape: unknown =
    read.kind === "ok"
      ? JSON.parse(JSON.stringify(read.value), hidden)
      : "not JSON";
  return { ...output, stdout: `${JSON.stringify(shape, null, 2)}\n` };
}

function recordJob(
  on: Host,
  ask: ReturnType<typeof nlmOn>,
  outputs: Map<string, Output>,
  folder: string,
): string {
  const keep = (name: string, output: Output) => {
    const { stdout } = output;
    const isJson =
      parseStrictJson(new TextEncoder().encode(stdout)).kind === "ok";
    outputs.set(name, {
      ...output,
      stdout: isJson ? stdout : "not JSON\n",
      stderr: "",
    });
    return stdout;
  };
  keep("usage-before", shapeOnly(ask("usage", "--json")));
  const notebook = madeIn(
    keep("notebook-made", ask("notebook", "create", notebookName, "--json")),
    "notebook_id",
  );
  if (notebook === undefined)
    return "no Notebook id came back; a Notebook may have been made, so look in NotebookLM before recording again";
  keep("notebooks", onlyOurs(ask("notebook", "list", "--json")));
  const noteFile = "made-up-note.md";
  if (
    writeRootedFile(folder, noteFile, new TextEncoder().encode(note)).kind !==
    "written"
  )
    return "the made-up note was not written";
  const source = madeIn(
    keep(
      "source-added",
      ask(
        "source",
        "add",
        notebook,
        "--file",
        join(folder, noteFile),
        "--wait",
        "--wait-timeout",
        "300",
        "--json",
      ),
    ),
    "source_id",
  );
  if (source === undefined) return "the made-up note was not added";
  keep("sources", ask("source", "list", notebook, "--json"));
  keep("jobs-none", ask("studio", "status", notebook, "--json"));
  const job = madeIn(
    keep(
      "job-started",
      ask(
        "infographic",
        "create",
        notebook,
        "--orientation",
        "portrait",
        "--detail",
        "concise",
        "--focus=Low tide is the best time to look for crabs.",
        "--source-ids",
        source,
        "--confirm",
        "--json",
      ),
    ),
    "artifact_id",
  );
  const status = () => ask("studio", "status", notebook, "--json");
  let latest = status();
  keep("jobs-running", latest);
  keep("usage-after", shapeOnly(ask("usage", "--json")));
  if (job === undefined)
    return "no Job id came back; a picture may have started, so look in the Notebook before recording again";
  const stateIn = ({ stdout }: Output) =>
    jobsIn(stdout, "infographic")?.find(({ id }) => id === job)?.state;
  for (
    let poll = 0;
    poll < pollLimit &&
    !["completed", "failed"].includes(stateIn(latest) ?? "");
    poll += 1
  ) {
    on.wait(pollMilliseconds);
    latest = status();
  }
  keep("jobs-ended", latest);
  if (stateIn(latest) !== "completed") return "the picture was not finished";
  const pictureFile = "made-up-picture.png";
  const downloaded = ask(
    "download",
    "infographic",
    notebook,
    "--id",
    job,
    "-o",
    join(folder, pictureFile),
    "--no-progress",
  );
  keep("downloaded", downloaded);
  if (downloaded.exitCode !== 0) return "the picture was not downloaded";
  const read = readRootedFile(folder, pictureFile, pictureByteLimit);
  if (read.kind !== "read") return "the picture could not be read";
  const parsed = parsePictureBytes(read.bytes);
  return parsed.ok
    ? "the picture is a whole PNG that Content Studio takes"
    : `Content Studio does not take the picture: ${parsed.cause}`;
}

function record(on: Host = host): number {
  if (on.nlm === null)
    throw refused(
      "nlm is missing from PATH",
      `install notebooklm-mcp-cli ${nlmVersion}, then run this again`,
    );
  const ask = nlmOn(on, on.nlm);
  const version = ask("--version");
  if (!isPinned(version.stdout, nlmVersion))
    throw refused(
      `nlm on PATH is not version ${nlmVersion}, so nothing was sent`,
      `put nlm ${nlmVersion} first on PATH, then run this again`,
    );
  const outputs = new Map([["version", version]]);
  const folder = mkdtempSync(join(tmpdir(), "record-notebook-jobs-"));
  let ending: string;
  try {
    ending = recordJob(on, ask, outputs, folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
  const left = `The Notebook "${notebookName}" stays in NotebookLM: delete it at https://notebooklm.google.com.`;
  const today = new Date().toISOString().slice(0, 10);
  const ids = new Map<string, string>();
  const cases = Object.fromEntries(
    [...outputs].map(([name, output]) => [
      name,
      {
        recorded: true,
        source: `Recorded from nlm ${nlmVersion} by scripts/record-notebook-jobs.ts on ${today} on a made-up note, then scrubbed. The notebooks case keeps only the made-up Notebook, and the usage cases keep only their shape.`,
        ...scrubbed(output, ids),
      },
    ]),
  );
  const text = `${JSON.stringify({ nlm: nlmVersion, ending, outputs: cases }, null, 2)}\n`;
  const leaks = [...new Set(leaksIn(text))];
  if (leaks.length > 0)
    throw refused(
      `The scrubbed output still holds private values (${leaks.join(", ")}), so nothing was written. ${left}`,
      "extend the scrub in scripts/record-studio-checks.ts, then run this again",
    );
  const written = writeRootedFile(
    on.fixtures,
    recordedFile,
    new TextEncoder().encode(text),
  );
  if (written.kind !== "written")
    throw refused(
      `${recordedFile} was not written (${written.kind}). ${left}`,
      "check tests/fixtures/notebooklm, then run this again",
    );
  on.say(
    `Recorded ${String(outputs.size)} answers into tests/fixtures/notebooklm/${recordedFile}: ${ending}. ${left}\n`,
  );
  return 0;
}

export const recordNotebookJobs = { record };

if (import.meta.main)
  await runEntry(
    {
      check: "record:notebook-jobs",
      repair: "read what that says before you run it again",
      docs,
      causeWithRepair: "as-is",
    },
    record,
  );
