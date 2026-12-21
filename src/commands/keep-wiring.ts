import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { boundary } from "agent-cli-kernel";
import { writeRootedFile } from "agent-cli-kernel/rooted-file";
import type { ProgramRequest, ProgramResult } from "agent-cli-kernel";
import { DriveKeep } from "../drive/keep.ts";
import { driveKeepChecks } from "../drive/keep-checks.ts";
import { parseStrictJson } from "../catalogue/strict-text.ts";
import type { BytesQuestion } from "../doctor/rules.ts";
import { credentialCause } from "../drive/credential.ts";
import { keepFixes } from "../drive/keep-fixes.ts";
import { localSignIn } from "../shared/local-sign-in.ts";
import type { LocalSignIn } from "../shared/local-sign-in.ts";
import { programEnvironment } from "./program-environment.ts";
import type { Environment } from "./program-environment.ts";
import { keepFind } from "./program-find.ts";
import type { ProgramFind } from "./program-find.ts";
import { programStart } from "./program-start.ts";
import { keepCheckSettings, keepSettingsFromState } from "./keep-settings.ts";
import { keepStateFor } from "./keep-state.ts";
import type { Ports } from "../shared/ports.ts";
import type { Wiring } from "./wiring.ts";

type KeepFiles = Parameters<
  ConstructorParameters<typeof DriveKeep>[0]["stage"]
>[0];

function stage(files: KeepFiles) {
  const root = mkdtempSync(join(tmpdir(), "agent-content-studio-keep-"));
  const paths = new Map<string, string>();
  const release = () => rm(root, { recursive: true, force: true });
  try {
    for (const file of files) {
      if (isAbsolute(file.path) || file.path.split(/[\\/]/).includes(".."))
        throw new Error(
          `${file.path} is not a relative path inside the Keep stage`,
        );
      const local = join(root, file.path);
      mkdirSync(dirname(local), { recursive: true });
      const written = writeRootedFile(root, file.path, file.bytes);
      if (written.kind !== "written")
        throw new Error(
          written.kind === "missing"
            ? `${local} has no folder to write into`
            : written.message,
        );
      paths.set(file.path, local);
    }
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    return Promise.reject(
      error instanceof Error ? error : new Error(String(error)),
    );
  }
  return Promise.resolve({ paths, release });
}

type Start = (request: ProgramRequest) => Promise<ProgramResult>;

export const keepProgram = "gog";

const otherIdentities = {
  GOG_ACCESS_TOKEN: undefined,
  GOG_AUTH_MODE: undefined,
  GOG_GOOGLE_API_BASE_URL: undefined,
};

function gogThrough(
  start: Start,
  find: ProgramFind,
  environment: Record<string, string>,
) {
  return async (args: readonly string[], timeoutMilliseconds: number) => {
    const path = await find(start);
    if (path === null) return { notInstalled: true as const };
    const ran = await start({
      executable: boundary.path(path),
      args,
      environment,
      timeoutMilliseconds,
      outputLimitBytes: 4_194_304,
      shutdownMilliseconds: 2_000,
    });
    if (ran.kind === "not-started")
      return { notStarted: `${ran.code}: ${ran.message}` };
    const unfinished = ran.outputTruncated
      ? "gog wrote more output than the Keep Port reads"
      : ran.terminationConfirmed
        ? undefined
        : "gog left a process running after it exited, so the Keep Port cannot trust its answer";
    return {
      exitCode: unfinished === undefined ? ran.exitCode : null,
      stdout: ran.stdout,
      stderr: unfinished ?? ran.stderr,
    };
  };
}

export const keepCredentialQuestion: BytesQuestion = {
  flag: "google-client",
  check: "keep.client.present",
  text: "Which Google client file should Setup hand to gog?",
  allowed:
    "the JSON file Google Cloud gives for an OAuth client of type Desktop app",
  parse(bytes) {
    const file = parseStrictJson(bytes);
    const cause =
      file.kind === "ok"
        ? credentialCause(file.value)
        : "it is not a UTF-8 JSON file";
    return cause === undefined ? { ok: true } : { ok: false, cause };
  },
};

export function driveKeepChecksFor(
  stateRoot: string,
  find: ProgramFind,
  limits: {
    readonly timeoutMilliseconds: number;
    readonly now: () => number;
    readonly signInMilliseconds?: number;
  } = { timeoutMilliseconds: 10_000, now: () => Date.now() },
  environment: Environment = process.env,
  signIn: LocalSignIn = localSignIn(environment, process.platform),
): Wiring["checks"] {
  const gogEnvironment = programEnvironment(environment, otherIdentities);
  const clientChosen = (environment.GOG_CLIENT ?? "").trim() !== "";
  return (inspect, files) => {
    const gog = keepFind(find);
    const settings = keepCheckSettings(stateRoot);
    const credential = files?.get(keepCredentialQuestion.flag);
    return driveKeepChecks({
      ...settings,
      credentialGiven: credential !== undefined,
      clientChosen,
      fixes: keepFixes({
        ...settings,
        credential,
        folderState: (email) => keepStateFor(stateRoot, email),
        start: programStart({
          name: keepProgram,
          find: gog,
          environment: gogEnvironment,
        }),
        clientChosen,
        signIn,
        signInMilliseconds: limits.signInMilliseconds ?? 600_000,
      }),
      gog: gogThrough(inspect, gog, gogEnvironment),
      now: limits.now,
      timeoutMilliseconds: limits.timeoutMilliseconds,
    });
  };
}

export function driveKeepFor(
  stateRoot: string,
  find: ProgramFind,
  environment: Environment = process.env,
): Ports["keep"] {
  const gogEnvironment = programEnvironment(environment, otherIdentities);
  const settings = () => keepSettingsFromState(stateRoot);
  return {
    kind: "per-run",
    module: "drive",
    settings,
    make(programs) {
      const [folder, account] = settings();
      if (!folder.ok) return folder;
      const gog = keepFind(find);
      const through = (start: Start) => {
        const run = gogThrough(start, gog, gogEnvironment);
        return (args: readonly string[]) => run(args, 300_000);
      };
      return {
        ok: true,
        value: new DriveKeep({
          folder: folder.value.value,
          account: account.ok
            ? { ok: true, value: account.value.value }
            : account,
          gog: through(programs.inspect),
          write: through(programs.write),
          stage,
        }),
      };
    },
  };
}
