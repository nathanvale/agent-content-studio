import { expect, test } from "bun:test";
import { DriveKeep } from "../src/drive/keep.ts";
import { RecordedDrive, keepFolder } from "./support/fakes/drive.ts";

const madeUpAccount = "made-up@example.com";

const noWrite = () => Promise.reject(new Error("no write in this test"));

test.each([
  {
    exit: {
      exitCode: 2,
      stdout: "",
      stderr:
        "Error: missing --account (or set GOG_ACCOUNT, set default via `gog auth manage`, or store exactly one token)\n",
    },
    cause:
      "gog is not signed in to Drive (Error: missing --account (or set GOG_ACCOUNT, set default via `gog auth manage`, or store exactly one token))",
    repair:
      "Set the keep-account Setting in the user Layer to the gog account that owns the keep-folder (gog auth list names them), then run this command again.",
  },
  {
    exit: {
      exitCode: 4,
      stdout: "",
      stderr: "Error: made-up expired token\n",
    },
    cause: "gog is not signed in to Drive (Error: made-up expired token)",
    repair: `Sign gog in again with gog auth add ${madeUpAccount} --services drive, check it with gog auth list --check, then run this command again.`,
  },
  {
    exit: {
      exitCode: 2,
      stdout: "",
      stderr: "Error: made-up unknown flag --colour\n",
    },
    cause:
      "The Keep Port cannot reach Drive (gog exited 2: Error: made-up unknown flag --colour)",
    repair:
      "Wait a minute, check that gog works from a terminal, then run this command again.",
  },
])(
  "ready answers gog exit $exit.exitCode with the repair for its case",
  async ({ exit, cause, repair }) => {
    const keep = new DriveKeep({
      folder: keepFolder,
      account: { ok: true, value: madeUpAccount },
      gog: () => Promise.resolve(exit),
      write: noWrite,
      stage: new RecordedDrive().stage,
    });
    expect(await keep.ready()).toEqual({ kind: "refused", cause, repair });
  },
);
