import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { keepStateFor } from "../src/commands/keep-state.ts";
import type { FixEnding, ProgramEnding } from "../src/doctor/rules.ts";
import { keepAccount } from "./support/fakes/keep-checks-gog.ts";
import { containing } from "./support/keep-checks-reports.ts";
import { endingFrom, ranKeepFix } from "./support/keep-fix.ts";
import { testFolder } from "./support/test-folder.ts";

const folder = "keep.folder.ready";
const noFolder = endingFrom("folder-search-none");
const leftRunning: ProgramEnding = {
  kind: "unconfirmed",
  cause: "gog left a process running after it ended.",
};

const cutShort: ProgramEnding = {
  kind: "exited",
  exitCode: 6,
  stdout: "made-up",
  stderr: "",
  truncated: true,
};

function gogError(exitCode: number, message: string): ProgramEnding {
  return {
    kind: "exited",
    exitCode,
    stdout: JSON.stringify({ error: { code: exitCode, message } }),
    stderr: "",
    truncated: false,
  };
}

const saidOf = (ending: FixEnding) => ("said" in ending ? ending.said : "");

async function folderAsked(answer: ProgramEnding) {
  const stateRoot = join(testFolder("keep-refusals-"), "state");
  const state = () => keepStateFor(stateRoot, keepAccount);
  const { ending } = await ranKeepFix(folder, [noFolder, answer], {
    folderState: state,
  });
  return { ending, note: state().asked().kind };
}

describe("a search Drive refuses", () => {
  test("says what Drive refused and how to repair it, and makes no folder", async () => {
    const { ending, asked } = await ranKeepFix(folder, [
      endingFrom("folder-search-api-off"),
    ]);
    expect(ending).toEqual({
      kind: "person",
      said: "Setup could not look in Drive for a Keep folder it made before, so it made none. Drive denied the request: Drive API is not enabled for this OAuth project. If the Drive API is off, turn it on at https://console.cloud.google.com/apis/library/drive.googleapis.com in the Google Cloud project of this Google client. If it is on, check that the keep-account Setting's account may make folders in Drive. Then run agent-content-studio setup again.",
      signIns: "go-on",
    });
    expect(asked).toHaveLength(1);
  });

  test.each([
    [
      "a sign-in gog no longer has",
      4,
      "No auth for drive KEEP@example.com",
      "gog auth add <keep-account>",
    ],
    [
      "a Google client gog no longer has",
      10,
      "OAuth client credentials missing for keep@example.com",
      "setup --google-client <the client file>",
    ],
    ["a rate limit", 7, "quota of keep@example.com", "Wait a few minutes"],
    ["no network", 1, "keep@example.com: no such host", "this Mac is online"],
    ["an odd answer", 5, "File not found: keep@example.com", "gog auth doctor"],
  ])(
    "%s has its own repair and names no account",
    async (_label, exitCode, message, repair) => {
      const { ending } = await ranKeepFix(folder, [
        gogError(exitCode, message),
      ]);
      expect(ending.kind).toBe("person");
      expect(saidOf(ending)).toContain(
        message.replace(/keep@example\.com/i, "<keep-account>"),
      );
      expect(saidOf(ending)).toContain(repair);
      expect(JSON.stringify(ending)).not.toMatch(/example\.com/i);
    },
  );
});

describe("a request to make the Keep folder", () => {
  test.each([
    ["a usage refusal, before any request", 2],
    ["no usable sign-in", 4],
    ["a denied request", 6],
    ["no Google client", 10],
  ])(
    "%s proves no folder was made, so the note goes and the next Setup asks again",
    async (_label, exitCode) => {
      const { ending, note } = await folderAsked(
        gogError(exitCode, "made-up refusal"),
      );
      expect(ending.kind).toBe("person");
      expect(saidOf(ending)).toContain("Drive made no Keep folder");
      expect(saidOf(ending)).toContain("made-up refusal");
      expect(note).toBe("not-asked");
    },
  );

  test.each([
    ["a success with no folder in it", gogError(0, "made-up")],
    ["a general error", gogError(1, "connection reset")],
    ["an empty result", gogError(3, "made-up")],
    ["a 404 for a request that names no item", gogError(5, "made-up")],
    [
      "a rate limit, which can follow a server error that gog retried",
      gogError(7, "x"),
    ],
    ["a server error", gogError(8, "made-up")],
    ["a cancelled run", gogError(130, "made-up")],
    ["a time limit", { kind: "timed-out" }],
    ["a cut-short refusal", cutShort],
    ["a program left running", leftRunning],
  ] as const satisfies readonly (readonly [string, ProgramEnding])[])(
    "%s proves nothing, so the note stays and the change is unconfirmed",
    async (_label, answer) => {
      const { ending, note } = await folderAsked(answer);
      expect(ending).toMatchObject({
        kind: "unconfirmed",
        cause: containing("Drive did not confirm the new Keep folder"),
      });
      expect(note).toBe("asked");
    },
  );

  test("an unclear answer still shows gog's cause and its repair", async () => {
    const { ending } = await folderAsked(gogError(8, "Backend Error"));
    expect(ending).toEqual({
      kind: "unconfirmed",
      cause:
        "Drive did not confirm the new Keep folder. Backend Error. Wait a few minutes and check that this Mac is online. Then run agent-content-studio setup again: it looks for that folder and never makes a second one.",
    });
  });

  test("a refusal whose note Setup cannot remove says which file blocks the next run", async () => {
    const { ending } = await ranKeepFix(
      folder,
      [noFolder, endingFrom("folder-refused-api-off")],
      {
        folderState: () => ({
          asked: () => ({ kind: "not-asked" }),
          ask: () => "claimed",
          release: () => ({ kind: "stuck", cause: "EACCES" }),
          saved: () => undefined,
        }),
      },
    );
    expect(ending.kind).toBe("person");
    expect(saidOf(ending)).toContain("Drive API is not enabled");
    expect(saidOf(ending)).toContain(
      "Setup could not remove its keep-folder-asked file from its state folder (EACCES): delete that file",
    );
  });
});

describe("the note that Setup asked Drive", () => {
  test("a note Setup cannot read is a refusal with a repair, never not asked", async () => {
    const { ending, asked } = await ranKeepFix(folder, [noFolder], {
      folderState: () => ({
        asked: () => ({ kind: "unreadable", cause: "EACCES" }),
        ask: () => "claimed",
        release: () => ({ kind: "released" }),
        saved: () => undefined,
      }),
    });
    expect(ending).toMatchObject({
      kind: "person",
      said: "Setup could not read its keep-folder-asked file in its state folder (EACCES), so it cannot tell whether it asked Drive for this folder before, and it made none. Give your user read permission on that file and folder, then run agent-content-studio setup again.",
    });
    expect(asked).toHaveLength(1);
  });

  test("a note Setup could neither confirm nor remove is named, and Drive is not asked", async () => {
    const { ending, asked } = await ranKeepFix(folder, [noFolder], {
      folderState: () => ({
        asked: () => ({ kind: "not-asked" }),
        ask: () => "left-behind",
        release: () => ({ kind: "stuck", cause: "EACCES" }),
        saved: () => undefined,
      }),
    });
    expect(ending.kind).toBe("person");
    expect(saidOf(ending)).toContain("It asked Drive for nothing");
    expect(saidOf(ending)).toContain("delete that file");
    expect(asked).toHaveLength(1);
  });
});

test.each(["keep.client.present", folder] as const)(
  "a first read that may still be running leaves %s unconfirmed, and nothing else starts",
  async (id) => {
    const { ending, asked } = await ranKeepFix(id, [leftRunning]);
    expect(ending).toEqual(leftRunning);
    expect(asked).toHaveLength(1);
  },
);
