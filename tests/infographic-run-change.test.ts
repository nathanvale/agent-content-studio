import { expect, test } from "bun:test";
import { RunKey } from "../src/artifact/rules.ts";
import { Catalogue } from "../src/catalogue/catalogue.ts";
import type { RunRecord } from "../src/catalogue/run-record.ts";
import { planInfographic } from "../src/commands/infographic-request.ts";
import { runInfographic } from "../src/commands/infographic-run.ts";
import { FakeNoteInfographicStudio } from "./support/fakes/infographic-studio.ts";
import {
  artifact,
  keepYes,
  keyMessage,
  noteStudio,
} from "./support/infographic.ts";

type Change = Parameters<typeof runInfographic>[0];

function openChange() {
  const seen = new Map<string, boolean>();
  const change: Change = {
    record: async (effect, operation, readBack) => {
      const made = await operation();
      seen.set(effect, await readBack(made));
      return made;
    },
    notNeeded: () => Promise.resolve(),
  };
  return { change, seen };
}

function workIn(
  cli: Pick<ReturnType<typeof noteStudio>, "home" | "catalogue">,
  catalogue = cli.catalogue,
) {
  const port = new FakeNoteInfographicStudio();
  const run = RunKey.parse("run-test-1");
  const settings = { shape: "tall", detail: "standard", style: null } as const;
  const planned = planInfographic(
    port,
    {
      sourcePath: "tides.md",
      keyMessage,
      outlinePath: undefined,
      settings,
      focus: undefined,
    },
    cli.home,
  );
  if (!planned.ok || !run.ok) throw new Error("The made-up request is wrong.");
  return {
    port,
    catalogue,
    clock: {
      now: () => 0,
      wait: () => Promise.resolve(),
      timeZone: "UTC",
    },
    run: run.value,
    planned,
    settings,
    requestSha256: "a".repeat(64),
    askedBy: "me",
    hasStarted: false,
    signal: new AbortController().signal,
  };
}

class ForgetfulCatalogue extends Catalogue {
  forgets: "runs" | "pictures" = "runs";

  override createRun(record: RunRecord): Promise<"created" | "exists"> {
    return this.forgets === "runs"
      ? Promise.resolve("created")
      : super.createRun(record);
  }

  override writeBytes(path: string, bytes: Uint8Array): Promise<void> {
    return this.forgets === "pictures" && path.endsWith(".png")
      ? Promise.resolve()
      : super.writeBytes(path, bytes);
  }
}

test("a change that starts after another command finished the picture sends nothing and leaves the final record alone", async () => {
  const studio = noteStudio();
  const command = await studio.yes();
  await studio.run(command);
  await studio.run(await keepYes(studio));
  const work = {
    ...workIn(studio),
    requestSha256: command[command.indexOf("--yes") + 1] ?? "",
  };
  const { change, seen } = openChange();
  expect(await runInfographic(change, work)).toMatchObject({
    kind: "refused",
    refusal: { preview: { stage: "final" } },
  });
  expect([...seen.keys()]).toEqual([]);
  expect(work.port.drawing.sent).toEqual([]);
  expect(await studio.run(["state", "report"])).toMatchObject({
    data: { artifacts: [{ artifact, stage: "final" }] },
  });
});

test("a Run record that did not reach the disk stops the change before anything is sent", async () => {
  const studio = noteStudio();
  const work = workIn(studio, new ForgetfulCatalogue(studio.catalogue.root));
  const { change, seen } = openChange();
  expect((await runInfographic(change, work)).kind).toBe("threw");
  expect([...seen]).toEqual([["infographic.begin", false]]);
  expect(work.port.drawing.sent).toEqual([]);
});

test("a picture that did not reach the disk is not reported as saved", async () => {
  const studio = noteStudio();
  const catalogue = new ForgetfulCatalogue(studio.catalogue.root);
  catalogue.forgets = "pictures";
  const { change, seen } = openChange();
  await runInfographic(change, workIn(studio, catalogue));
  expect(seen.get("record.preview")).toBe(false);
});

test("a limit counts as answered only once its attempt is closed", async () => {
  const studio = noteStudio();
  const work = workIn(studio);
  work.port.drawing.answer = { kind: "limit", until: null };
  const { change, seen } = openChange();
  expect(await runInfographic(change, work)).toMatchObject({
    kind: "answered",
    answer: { kind: "limit" },
  });
  expect(seen.get("infographic.ask")).toBe(true);
});
