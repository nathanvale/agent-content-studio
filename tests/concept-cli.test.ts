import { expect, test } from "bun:test";
import { readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RunKey } from "../src/artifact/rules.ts";
import { requestFor, requestSha256Of } from "../src/concept/rules.ts";
import { madeUpConcept } from "./support/concept.ts";
import { testFolder } from "./support/test-folder.ts";

const cli = join(import.meta.dir, "../src/cli.ts");

test("the released command has no image Studio, so a Plan and even a right yes answer not in this release and write nothing", () => {
  const home = testFolder("concept-cli-");
  try {
    writeFileSync(join(home, "concept.json"), JSON.stringify(madeUpConcept));
    const run = RunKey.parse("run-released");
    if (!run.ok) throw new Error(run.cause);
    const fingerprint = requestSha256Of(requestFor(run.value, madeUpConcept));
    const invoke = (...argv: readonly string[]) => {
      const ran = Bun.spawnSync(
        [process.execPath, cli, "meme", "make", ...argv],
        {
          cwd: home,
          env: {
            ...process.env,
            XDG_STATE_HOME: join(home, "state"),
            NO_COLOR: "1",
          },
          stdout: "pipe",
          stderr: "pipe",
          timeout: 20_000,
        },
      );
      return {
        exitCode: ran.exitCode,
        stdout: ran.stdout.toString(),
        stderr: ran.stderr.toString(),
      };
    };
    const missing = {
      exitCode: 3,
      stdout: "",
      stderr:
        "agent-content-studio: The image Studio Port has no Adapter in this release: the image-studio module arrives in a later release. [DOMAIN_ADAPTER_MISSING]\nRepair: Use a release that ships the Adapter the message names; nothing was sent or spent.\n",
    };
    expect([
      invoke("plan", "--concept", "concept.json"),
      invoke(
        "--concept",
        "concept.json",
        "--run",
        "run-released",
        "--yes",
        fingerprint,
      ),
    ]).toEqual([missing, missing]);
    expect(readdirSync(home)).toEqual(["concept.json"]);
  } finally {
    rmSync(home, { recursive: true });
  }
}, 30_000);
