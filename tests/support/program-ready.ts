import { join } from "node:path";
import { boundedWait } from "./bounded-wait.ts";

const pipeName = "started.pipe";

export function startedPipe(folder: string): string {
  const pipe = join(folder, pipeName);
  const made = Bun.spawnSync(["mkfifo", pipe]);
  if (made.exitCode !== 0)
    throw new Error(`mkfifo made no pipe at ${pipe}: ${String(made.stderr)}`);
  return pipe;
}

export function sleepsAndSays(pipe: string, pidPath: string, seconds: number) {
  return `sleep ${String(seconds)} & child=$!; echo $child > "${pidPath}"; echo $child > "${pipe}" & wait $child; `;
}

export async function startedProgram(
  folder: string,
  run: {
    readonly ended: Promise<unknown>;
    readonly calls: () => Readonly<Record<string, readonly string[]>>;
    readonly limitMilliseconds?: number;
  },
): Promise<number> {
  const reader = Bun.spawn(["cat", join(folder, pipeName)], {
    stdout: "pipe",
    stderr: "ignore",
  });
  try {
    return await boundedWait(
      [
        new Response(reader.stdout).text().then(Number),
        run.ended.then((ran) => {
          throw new Error(`The run ended first: ${JSON.stringify(ran)}`);
        }),
      ],
      {
        limitMilliseconds: run.limitMilliseconds ?? 60_000,
        what: "The made-up program's start",
      },
    );
  } catch (error) {
    throw new Error(
      `${error instanceof Error ? error.message : String(error)} Calls so far: ${JSON.stringify(run.calls())}`,
      { cause: error },
    );
  } finally {
    reader.kill();
  }
}

export function foundAt(path: string | null): () => Promise<string | null> {
  return () => Promise.resolve(path);
}

export function notInstalled() {
  return Promise.resolve({ notInstalled: true as const });
}
