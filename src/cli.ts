import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { runProcess } from "agent-cli-kernel";
import { xdgBaseFolder } from "agent-cli-kernel/xdg-base";
import { credentialsChecksFor } from "./commands/credentials-checks.ts";
import {
  checkoutChecks,
  publishChecksFor,
  setupChecksFrom,
} from "./commands/doctor-wiring.ts";
import {
  driveKeepChecksFor,
  driveKeepFor,
  googleClientQuestion,
  keepProgram,
} from "./commands/keep-wiring.ts";
import {
  imageStudioFor,
  openAiInfographicStudioFor,
  recordedImageStudiosFor,
} from "./commands/image-studio-wiring.ts";
import { readPrivateFolderSetting } from "./commands/private-folder-settings.ts";
import { notebookInfographicStudioFor } from "./commands/infographic-studio-wiring.ts";
import {
  findCredentials,
  pinnedProgramFind,
  programFind,
} from "./commands/program-find.ts";
import { studioCli } from "./commands/studio-cli.ts";
import { studioProgramCheckFor } from "./commands/studio-program-check.ts";
import {
  studioSignInChecksFor,
  studioSignInFor,
} from "./commands/studio-wiring.ts";
import { builtInArchetypes, builtInPacks } from "./commands/settings.ts";
import { uuidFrom } from "./commands/uuid.ts";
import {
  keepAccountQuestion,
  studioAccountQuestion,
} from "./settings/rules.ts";

const stateHome =
  xdgBaseFolder(process.env, "state") ?? join(homedir(), ".local", "state");

const stateRoot = join(stateHome, "agent-content-studio");

const checkout = join(import.meta.dir, "..");
const misePath = Bun.which("mise");
const find = (tool: string) => programFind(checkout, misePath, tool);
const findPinned = (tool: string) =>
  pinnedProgramFind(checkout, misePath, tool);

const missing = (module: string) => ({ kind: "missing", module }) as const;

const signIn = studioSignInFor(stateRoot, findPinned("nlm"));

const clock = {
  now: () => Date.now(),
  wait: async (milliseconds: number, signal: AbortSignal) => {
    try {
      await delay(milliseconds, undefined, { signal });
    } catch (error) {
      if (!signal.aborted) throw error;
    }
  },
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
};

const credentialsProgram = findCredentials(process.env.PATH);

const ports = {
  signIn,
  studio: missing("notebooklm"),
  imageStudio: imageStudioFor(stateRoot, credentialsProgram),
  recordedImageStudios: recordedImageStudiosFor(stateRoot),
  infographicStudio: notebookInfographicStudioFor(
    signIn,
    findPinned("nlm"),
    clock,
  ),
  namedInfographicStudios: {
    openai: openAiInfographicStudioFor(stateRoot, credentialsProgram),
  },
  credentials: missing("credentials"),
  publish: missing("r2"),
  keep: driveKeepFor(stateRoot, find(keepProgram)),
} as const;

const { contract, setup } = studioCli({
  stateRoot,
  privateFolder: () => readPrivateFolderSetting(stateRoot, checkout),
  workingFolder: process.cwd(),
  ports,
  clock,
  mint: {
    runKey: () =>
      `run-${uuidFrom(Date.now(), crypto.getRandomValues(new Uint8Array(10)))}`,
    episodeGuid: () =>
      `urn:uuid:${uuidFrom(Date.now(), crypto.getRandomValues(new Uint8Array(10)))}`,
  },
  packs: builtInPacks,
  archetypes: builtInArchetypes,
  packsFolder: join(checkout, "packs"),
  pollMilliseconds: 10_000,
  checks: setupChecksFrom(
    checkoutChecks(checkout, misePath, {
      bunPath: Bun.which("bun"),
    }),
    studioProgramCheckFor(findPinned("nlm")),
    studioSignInChecksFor(stateRoot, findPinned("nlm")),
    credentialsChecksFor(stateRoot, credentialsProgram),
    driveKeepChecksFor(stateRoot, find(keepProgram)),
    publishChecksFor(ports.publish),
  ),
  questions: [studioAccountQuestion, keepAccountQuestion],
  files: [googleClientQuestion],
  prompt: null,
});

if (import.meta.main) await runProcess(contract, setup)(process.argv.slice(2));
