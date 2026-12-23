import type { ProgramEnding } from "../../src/doctor/rules.ts";
import { keepFixes } from "../../src/drive/keep-fixes.ts";
import type { FolderState } from "../../src/drive/keep-fixes.ts";
import { keepAccount, keepCheckOutput } from "./fakes/keep-checks-gog.ts";

type Tools = Parameters<typeof keepFixes>[0];

export function endingFrom(fixture: string): ProgramEnding {
  const { exitCode, stdout, stderr } = keepCheckOutput(fixture);
  return {
    kind: "exited",
    exitCode: exitCode ?? -1,
    stdout,
    stderr,
    truncated: false,
  };
}

export const madeUpNote = "keep-folder-asked-0123456789abcdef";

export function folderStateWith(state: Partial<FolderState> = {}) {
  return (): FolderState => ({
    file: madeUpNote,
    asked: () => ({ kind: "not-asked" }),
    ask: () => "claimed",
    release: () => ({ kind: "released" }),
    ...state,
  });
}

export async function ranKeepFix(
  id: keyof ReturnType<typeof keepFixes>,
  endings: readonly ProgramEnding[],
  tools: Partial<Tools> = {},
) {
  const asked: string[] = [];
  const queue = [...endings];
  const fix = keepFixes({
    account: { ok: true, value: keepAccount },
    folderUnset: true,
    folderState: folderStateWith(),
    client: new TextEncoder().encode("{}"),
    start: (_change, args) => {
      asked.push(args.join(" "));
      const next = queue.shift();
      return next === undefined
        ? Promise.reject(new Error(`no answer for ${args.join(" ")}`))
        : Promise.resolve(next);
    },
    signIn: { ok: true },
    signInMilliseconds: 600_000,
    clientChosen: false,
    ...tools,
  })[id];
  if (fix === undefined) throw new Error(`no Fix for ${id}`);
  const ending = await fix.run(() =>
    Promise.reject(new Error("no program runs in this test")),
  );
  return { ending, asked };
}
