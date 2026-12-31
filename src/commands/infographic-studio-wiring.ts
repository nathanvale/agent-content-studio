import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boundary } from "agent-cli-kernel";
import { writeRootedFile } from "agent-cli-kernel/rooted-file";
import { notebookInfographicStudio } from "../notebooklm/infographic-studio.ts";
import type { NotebookReadiness, NotebookTools } from "../notebooklm/jobs.ts";
import type {
  Adapter,
  InfographicStudioPort,
  Ports,
  ProgramStart,
  SignInPort,
} from "../shared/ports.ts";
import { readBytes } from "../shared/read-bytes.ts";
import { adapterFor, signInPortFor } from "./preflight.ts";
import { programEnvironment } from "./program-environment.ts";
import type { Environment } from "./program-environment.ts";
import { programExit } from "./program-exit.ts";
import { keepFind } from "./program-find.ts";
import type { ProgramFind } from "./program-find.ts";

export const nlmChanges = {
  NOTEBOOKLM_DISABLE_HEADLESS_REFRESH: "1",
  NOTEBOOKLM_COOKIES: undefined,
  NOTEBOOKLM_DOWNLOAD_DIR: undefined,
  NOTEBOOKLM_ALLOWED_FILE_DIRS: undefined,
  FORCE_COLOR: undefined,
};

const signInRepair =
  "run agent-content-studio setup at this Mac's own screen, or through screen sharing, to sign in to NotebookLM";

const noPrograms: ProgramStart = () =>
  Promise.reject(new Error("this command starts no program"));

async function inOwnFolder<T>(use: (folder: string) => Promise<T>): Promise<T> {
  const folder = await mkdtemp(join(tmpdir(), "agent-content-studio-nlm-"));
  try {
    return await use(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

const files: NotebookTools["files"] = {
  withText: (name, text, use) =>
    inOwnFolder((folder) => {
      const written = writeRootedFile(
        folder,
        name,
        new TextEncoder().encode(text),
      );
      if (written.kind !== "written")
        throw new Error(
          "The note could not be written to this Mac's temporary folder",
        );
      return use(join(folder, name));
    }),
  filledBy: (name, limitBytes, fill) =>
    inOwnFolder(async (folder) => {
      if (!(await fill(join(folder, name)))) return undefined;
      const read = readBytes(folder, name, limitBytes);
      return read.kind === "read" ? read.bytes : undefined;
    }),
};

async function readinessFrom(signIn: SignInPort): Promise<NotebookReadiness> {
  try {
    const { kind } = await signIn.check();
    return kind === "signed-in"
      ? { kind: "ready" }
      : { kind: "sign-in", repair: signInRepair };
  } catch (error) {
    return {
      kind: "not-ready",
      cause: error instanceof Error ? error.message : String(error),
      repair: "do what that says",
    };
  }
}

export function notebookInfographicStudioFor(
  signIn: Ports["signIn"],
  find: ProgramFind,
  clock: NotebookTools["clock"],
  environment: Environment = process.env,
): Extract<Ports["infographicStudio"], { readonly kind: "per-run" }> {
  const nlmEnvironment = programEnvironment(environment, nlmChanges);
  return {
    kind: "per-run",
    module: "notebooklm",
    make(inspect) {
      const nlm = keepFind(find);
      const through =
        (start: ProgramStart) =>
        async (args: readonly string[], timeoutMilliseconds: number) => {
          const found = await nlm(inspect);
          return found.kind === "found"
            ? programExit(
                await start({
                  executable: boundary.path(found.path),
                  args,
                  environment: nlmEnvironment,
                  timeoutMilliseconds,
                  outputLimitBytes: 4_194_304,
                  shutdownMilliseconds: 2_000,
                }),
              )
            : found;
        };
      return notebookInfographicStudio({
        inspect: through(inspect),
        writeWith: (start) => through(start ?? noPrograms),
        signedIn: async () => {
          const port = signInPortFor(signIn, inspect);
          return port.ok
            ? readinessFrom(port.port)
            : {
                kind: "not-ready",
                cause: port.message,
                repair: "use a release that has it",
              };
        },
        files,
        clock,
      });
    },
  };
}

export function infographicStudioPortFor(
  adapter: Ports["infographicStudio"],
  inspect: ProgramStart = noPrograms,
): ReturnType<typeof adapterFor<InfographicStudioPort>> {
  const ready: Adapter<InfographicStudioPort> =
    adapter.kind === "per-run"
      ? { kind: "ready", port: adapter.make(inspect) }
      : adapter;
  return adapterFor(ready, "infographic Studio");
}
