import { expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { RunKey } from "../src/artifact/rules.ts";
import { PictureProgramStudio } from "../src/image-studio/image-studio.ts";
import { removeRunFolder } from "../src/image-studio/run-remove.ts";
import { studioLock } from "../src/image-studio/studio-lock.ts";
import { FakeCredentials } from "./support/fakes/credentials.ts";
import { testFolder } from "./support/test-folder.ts";

test("clearing a Run also clears its part-written pointers, and keeps another Run's", async () => {
  const picturesFolder = testFolder("image-studio-remove-");
  chmodSync(picturesFolder, 0o700);
  const studio = new PictureProgramStudio({
    picturesFolder,
    credentials: new FakeCredentials(new Map()),
    program: "/bin/false",
    credential: "unused",
    now: () => 0,
  });
  const run = RunKey.parse("moon");
  if (!run.ok) throw new Error(run.cause);
  const pointers = {
    ".next.json.tmp-own": '{"version":1,"run":"moon","yes":"',
    ".drawing.json.tmp-own": '{"version":1,"run":"moon"}',
    ".next.json.tmp-other": '{"version":1,"run":"moon-try-2"}',
  };
  for (const [name, text] of Object.entries(pointers))
    writeFileSync(join(picturesFolder, name), text, { mode: 0o600 });
  const answer = await studio.remove(run.value);
  expect(answer).toEqual({ kind: "cleared", left: [] });
  expect(
    readdirSync(picturesFolder).filter((name) => name.includes(".tmp-")),
  ).toEqual([".next.json.tmp-other"]);
  rmSync(picturesFolder, { recursive: true, force: true });
});

test("a drawing.json or next.json that names no Run stays and is reported", () => {
  const picturesFolder = testFolder("image-studio-remove-pointers-");
  chmodSync(picturesFolder, 0o700);
  const run = RunKey.parse("moon");
  if (!run.ok) throw new Error(run.cause);
  const pointers = ["drawing.json", "next.json"].map((name) =>
    join(picturesFolder, name),
  );
  for (const path of pointers)
    writeFileSync(path, '{"run":"mo', { mode: 0o600 });
  const answer = removeRunFolder(picturesFolder, run.value, studioLock);
  expect(answer).toEqual({ kind: "cleared", left: pointers });
  for (const path of pointers) expect(existsSync(path)).toBe(true);
  rmSync(picturesFolder, { recursive: true, force: true });
});

test("the drawing program cannot start while a Run is being cleared", () => {
  const picturesFolder = testFolder("image-studio-remove-lock-");
  chmodSync(picturesFolder, 0o700);
  const run = RunKey.parse("moon");
  if (!run.ok) throw new Error(run.cause);
  const pointer = join(picturesFolder, ".next.json.tmp-own");
  writeFileSync(pointer, '{"run":"moon"}', { mode: 0o600 });
  const steps: string[] = [];
  const answer = removeRunFolder(picturesFolder, run.value, {
    ...studioLock,
    takeProgram: (folder) => {
      const taken = studioLock.takeProgram(folder);
      if (taken.status !== "taken") return taken;
      steps.push("taken");
      return {
        ...taken,
        lock: {
          ...taken.lock,
          release: () => {
            steps.push(existsSync(pointer) ? "too early" : "released");
            taken.lock.release();
          },
        },
      };
    },
  });
  expect(answer.kind).toBe("cleared");
  expect(steps).toEqual(["taken", "released"]);
  expect(studioLock.checkProgram(picturesFolder).status).toBe("free");
  rmSync(picturesFolder, { recursive: true, force: true });
});

test("a Run named run does not take another Run's pointer, and a pointer that names no Run is reported", () => {
  const picturesFolder = testFolder("image-studio-remove-names-");
  chmodSync(picturesFolder, 0o700);
  const run = RunKey.parse("run");
  if (!run.ok) throw new Error(run.cause);
  const other = join(picturesFolder, ".next.json.tmp-other");
  writeFileSync(other, '{"version":1,"run":"moon"}', { mode: 0o600 });
  const unreadable = join(picturesFolder, ".next.json.tmp-large");
  writeFileSync(unreadable, " ".repeat(1024 * 1024 + 1), { mode: 0o600 });
  const cutOff = join(picturesFolder, ".next.json.tmp-cut-off");
  writeFileSync(cutOff, '{"version":1,"run":"ru', { mode: 0o600 });
  const answer = removeRunFolder(picturesFolder, run.value, studioLock);
  if (answer.kind !== "cleared") throw new Error(answer.kind);
  expect(answer.left.toSorted()).toEqual([cutOff, unreadable]);
  for (const path of [other, unreadable, cutOff])
    expect(existsSync(path)).toBe(true);
  rmSync(picturesFolder, { recursive: true, force: true });
});
