import { expect } from "bun:test";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runInProcess } from "agent-cli-kernel";
import { runProcessRecorded } from "agent-cli-kernel/testing";
import type {
  ImageStudioPort,
  InfographicStudioPort,
  KeepPort,
  Ports,
  RecordedImageStudio,
} from "../../src/shared/ports.ts";
import type { SignInState } from "../../src/studio/rules.ts";
import { readPrivateFolderSetting } from "../../src/commands/private-folder-settings.ts";
import { studioCli } from "../../src/commands/studio-cli.ts";
import type { Wiring } from "../../src/commands/wiring.ts";
import type { PrivateFolderSetting } from "../../src/settings/private-folder.ts";
import { localChecks } from "../../src/doctor/local.ts";
import {
  builtInArchetypes,
  builtInPacks,
} from "../../src/commands/settings.ts";
import { FakeCheckout } from "./fakes/checkout.ts";
import { FakeImageStudio } from "./fakes/image-studio.ts";
import { FakeNoteInfographicStudio } from "./fakes/infographic-studio.ts";
import { FakeCredentials } from "./fakes/credentials.ts";
import { FakeKeep } from "./fakes/keep.ts";
import { FakePublish } from "./fakes/publish.ts";
import { FakeSignIn } from "./fakes/sign-in.ts";
import { FakeStudio } from "./fakes/studio.ts";
import { testFolder } from "./test-folder.ts";

export const publishSecret = "made-up-origin-secret-4f9c2a";

type Options = {
  readonly studio?: FakeStudio;
  readonly imageStudio?: FakeImageStudio;
  readonly imageStudioPort?: (stateRoot: string) => ImageStudioPort;
  readonly imageStudioAdapter?: (stateRoot: string) => Ports["imageStudio"];
  readonly recordedImageStudios?: (
    stateRoot: string,
  ) => readonly RecordedImageStudio[];
  readonly infographicStudio?: InfographicStudioPort;
  readonly infographicAdapter?: Ports["infographicStudio"];
  readonly openAiInfographicStudio?: (
    stateRoot: string,
  ) => Ports["infographicStudio"];
  readonly signIn?: SignInState;
  readonly signInAdapter?: Ports["signIn"];
  readonly packs?: readonly unknown[];
  readonly archetypes?: readonly unknown[];
  readonly packsFolder?: string;
  readonly credentials?: ReadonlyMap<string, string>;
  readonly credentialsScript?: ConstructorParameters<typeof FakeCredentials>[1];
  readonly publishScript?: ConstructorParameters<typeof FakePublish>[2];
  readonly keep?: FakeKeep;
  readonly keepPort?: KeepPort;
  readonly keepAdapter?: (stateRoot: string) => Ports["keep"];
  readonly stateFolder?: string;
  readonly privateFolder?: string | null | (() => PrivateFolderSetting);
  readonly checkout?: string;
  readonly checks?: Wiring["checks"];
  readonly questions?: Wiring["questions"];
  readonly files?: Wiring["files"];
  readonly prompt?: Wiring["prompt"];
  readonly initialNow?: number;
  readonly timeZone?: string;
  readonly runKey?: () => string;
};

function buildSkeletonPorts(
  options: Options,
  stateRoot: string,
  fakes: {
    readonly studio: FakeStudio;
    readonly imageStudio: FakeImageStudio;
    readonly signIn: FakeSignIn;
    readonly credentials: FakeCredentials;
    readonly publish: FakePublish;
    readonly keep: FakeKeep;
  },
): Ports {
  return {
    signIn: options.signInAdapter ?? { kind: "ready", port: fakes.signIn },
    studio: { kind: "ready", port: fakes.studio },
    imageStudio: options.imageStudioAdapter?.(stateRoot) ?? {
      kind: "ready",
      get port(): ImageStudioPort {
        if (options.imageStudioPort !== undefined)
          return options.imageStudioPort(stateRoot);
        fakes.imageStudio.onReady?.();
        return fakes.imageStudio;
      },
    },
    recordedImageStudios: options.recordedImageStudios?.(stateRoot) ?? [],
    infographicStudio: options.infographicAdapter ?? {
      kind: "ready",
      port: options.infographicStudio ?? new FakeNoteInfographicStudio(),
    },
    namedInfographicStudios: {
      get openai() {
        return (
          options.openAiInfographicStudio?.(stateRoot) ?? {
            kind: "missing",
            module: "openai",
          }
        );
      },
    },
    credentials: { kind: "ready", port: fakes.credentials },
    publish: { kind: "ready", port: fakes.publish },
    keep: options.keepAdapter?.(stateRoot) ?? {
      kind: "ready",
      port: options.keepPort ?? fakes.keep,
    },
  };
}

const defaultCheckout = join(import.meta.dir, "../..");

function privateFolderLookupFor(
  options: Options,
  stateRoot: string,
): () => PrivateFolderSetting {
  const configured = options.privateFolder;
  if (configured === undefined) {
    const checkout = options.checkout ?? defaultCheckout;
    return () => readPrivateFolderSetting(stateRoot, checkout);
  }
  if (typeof configured === "function") return configured;
  if (configured === null)
    return () => ({
      status: "not-set",
      where: join(stateRoot, "settings.json"),
    });
  return () => ({ status: "set", path: configured });
}

export function skeleton(options: Options = {}) {
  const home = testFolder("skeleton-");
  const studio = options.studio ?? new FakeStudio();
  const imageStudio = options.imageStudio ?? new FakeImageStudio();
  const signIn = new FakeSignIn(options.signIn);
  const credentials = new FakeCredentials(
    options.credentials ?? new Map([["publish-origin", publishSecret]]),
    options.credentialsScript,
  );
  const publish = new FakePublish(
    ["test"],
    publishSecret,
    options.publishScript,
  );
  const keep = options.keep ?? new FakeKeep();
  const stateRoot = resolve(home, options.stateFolder ?? "state");
  let now = options.initialNow ?? 0;
  const timeZone = options.timeZone ?? "UTC";
  let minted = 0;
  const ports = buildSkeletonPorts(options, stateRoot, {
    studio,
    imageStudio,
    signIn,
    credentials,
    publish,
    keep,
  });
  const cli = studioCli({
    stateRoot,
    privateFolder: privateFolderLookupFor(options, stateRoot),
    workingFolder: home,
    ports,
    clock: {
      now: () => now,
      wait: (milliseconds) => {
        now += milliseconds;
        studio.tick();
        return Promise.resolve();
      },
      timeZone,
    },
    mint: {
      runKey: () => {
        if (options.runKey !== undefined) return options.runKey();
        minted += 1;
        return `run-test-${String(minted)}`;
      },
      episodeGuid: () => {
        minted += 1;
        return `urn:uuid:0190a1b2-c3d4-7e5f-8a6b-${String(minted).padStart(12, "0")}`;
      },
    },
    packs: options.packs ?? builtInPacks,
    archetypes: options.archetypes ?? builtInArchetypes,
    packsFolder: options.packsFolder ?? join(import.meta.dir, "../../packs"),
    pollMilliseconds: 1000,
    checks: options.checks ?? (() => localChecks(new FakeCheckout())),
    questions: options.questions ?? [],
    files: options.files ?? [],
    prompt: options.prompt ?? null,
  });
  const invoke = runInProcess(cli.contract, cli.setup);
  const invokePlain = runProcessRecorded(cli.contract, cli.setup);
  const outputs: string[] = [];
  const run = async (argv: readonly string[]) => {
    const ran = await invoke([...argv, "--json"]);
    if (ran.kind !== "envelope")
      throw new Error(
        `Expected an envelope from ${argv.join(" ")}, got ${ran.kind}.`,
      );
    outputs.push(JSON.stringify(ran.envelope));
    return { ...ran.envelope.result, message: ran.envelope.message };
  };
  const runPlain = (argv: readonly string[]) =>
    invokePlain(argv, { env: { COLUMNS: "80", NO_OSC_STATUS: "1" } });
  const note = join(home, "note.md");
  writeFileSync(note, "# A made-up note\n\nTwo ideas worth a short talk.\n");
  return {
    home,
    stateRoot,
    note,
    run,
    runPlain,
    outputs,
    setNow: (nextMs: number) => {
      now = nextMs;
    },
    advanceNow: (deltaMs: number) => {
      now += deltaMs;
    },
    fakes: { studio, imageStudio, signIn, credentials, publish, keep },
  };
}

export async function makePreview(
  studio: ReturnType<typeof skeleton>,
  run: string,
): Promise<string> {
  const made = await studio.run([
    "artifact",
    "make",
    "--source",
    studio.note,
    "--run",
    run,
  ]);
  expect(made).toMatchObject({ causeCode: "SUCCESS_COMPLETED" });
  return `art-${run}`;
}
