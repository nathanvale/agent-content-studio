import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ProgramRequest, ProgramResult } from "agent-cli-kernel";
import { notebookInfographicStudioFor } from "../../src/commands/infographic-studio-wiring.ts";
import { studioSignInFor } from "../../src/commands/studio-wiring.ts";
import type { NoteInfographicStudio } from "../../src/shared/ports.ts";
import type { FakeNotebookNlm } from "./fakes/notebook-nlm.ts";
import { studioAccount } from "./fakes/studio-checks.ts";
import { foundAt } from "./program-ready.ts";
import { testFolder } from "./test-folder.ts";

export function madeUpClock() {
  let now = 0;
  return {
    now: () => now,
    wait: (milliseconds: number) => {
      now += milliseconds;
      return Promise.resolve();
    },
  };
}

export function notebookAdapter(
  nlm: string,
  environment: Parameters<typeof notebookInfographicStudioFor>[3] = {
    PATH: process.env.PATH,
  },
) {
  const stateRoot = testFolder("notebook-studio-");
  writeFileSync(
    join(stateRoot, "settings.json"),
    JSON.stringify({ "studio-account": studioAccount }),
    { mode: 0o600 },
  );
  const find = foundAt(nlm);
  return notebookInfographicStudioFor(
    studioSignInFor(stateRoot, find, undefined, environment),
    find,
    madeUpClock(),
    environment,
  );
}

export function startsIn(fake: FakeNotebookNlm) {
  const requests: ProgramRequest[] = [];
  const start = (request: ProgramRequest): Promise<ProgramResult> => {
    requests.push(request);
    const { exitCode, stdout, stderr } = fake.answer(request.args ?? []);
    return Promise.resolve({
      kind: "ran",
      exitCode,
      stdout,
      stderr,
      outputTruncated: false,
      terminationConfirmed: true,
    });
  };
  return { start, requests };
}

export function notebookStudio(fake: FakeNotebookNlm): NoteInfographicStudio {
  const { start } = startsIn(fake);
  const port = () => {
    const made = notebookAdapter("/made-up/nlm").make(start);
    if (made.takes !== "note") throw new Error("NotebookLM takes a note.");
    return made;
  };
  const { takes, studio, madeBy, styles } = port();
  return {
    takes,
    studio,
    madeBy,
    styles,
    plan: (request) => port().plan(request),
    look: (run) => port().look(run),
    draw: (run, request, yes, signal) =>
      port().draw(run, request, yes, signal, start),
  };
}
