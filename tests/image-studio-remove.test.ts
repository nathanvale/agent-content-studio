import { expect, test } from "bun:test";
import { chmodSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RunKey } from "../src/artifact/rules.ts";
import { PictureProgramStudio } from "../src/image-studio/image-studio.ts";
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
