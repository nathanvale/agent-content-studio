import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { keepStateFor } from "../src/commands/keep-state.ts";
import type { FixEnding, ProgramEnding } from "../src/doctor/rules.ts";
import { keepAccount } from "./support/fakes/keep-checks-gog.ts";
import { containing } from "./support/keep-checks-reports.ts";
import {
  endingFrom,
  folderStateWith,
  madeUpNote,
  ranKeepFix,
} from "./support/keep-fix.ts";
import { testFolder } from "./support/test-folder.ts";

const folder = "keep.folder.ready";
const noFolder = endingFrom("folder-search-none");
const leftRunning: ProgramEnding = {
  kind: "unconfirmed",
  cause: "gog left a process running after it ended.",
};

const notStarted: ProgramEnding = {
  kind: "not-started",
  cause: "gog is not installed.",
  repair: "Install gog.",
};

function exitedTwo(stderr: string, stdout = ""): ProgramEnding {
  return { kind: "exited", exitCode: 2, stdout, stderr, truncated: false };
}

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

const stuck = () => ({ kind: "stuck", cause: "EACCES" }) as const;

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
    ["a usage refusal", gogError(2, "made-up refusal")],
    ["no Google client", gogError(10, "made-up refusal")],
    [
      "no stored sign-in",
      gogError(4, "No auth for drive keep@example.com.\n\nOAuth: made-up"),
    ],
    [
      "a missing keyring secret",
      gogError(
        4,
        "Secret not found in keyring (refresh token missing). Run: gog auth add <email>",
      ),
    ],
    ["a gog that never started", notStarted],
  ] as const satisfies readonly (readonly [string, ProgramEnding])[])(
    "%s comes before any request, so the note goes and the next Setup asks again",
    async (_label, answer) => {
      const { ending, note } = await folderAsked(answer);
      expect(ending.kind).toBe("person");
      expect(saidOf(ending)).toContain("Setup asked Drive for no Keep folder");
      expect(saidOf(ending)).not.toContain("example.com");
      expect(note).toBe("not-asked");
    },
  );

  test("a gog that never started names its cause and its repair", async () => {
    const { ending } = await folderAsked(notStarted);
    expect(saidOf(ending)).toBe(
      "Setup asked Drive for no Keep folder. gog is not installed. Install gog. Then run agent-content-studio setup again.",
    );
  });

  test.each([
    [
      "an expired sign-in",
      4,
      "OAuth token expired or revoked (invalid_grant); run gog auth add",
      "gog auth add <keep-account>",
    ],
    [
      "a sign-in Drive does not accept",
      4,
      "Google API error (401 authError): made-up",
      "gog auth add <keep-account>",
    ],
    [
      "a 401 that quotes gog's own words",
      4,
      "Google API error (401 authError): No auth for drive made-up",
      "gog auth add <keep-account>",
    ],
    [
      "a denied request",
      6,
      "Google API error (403 forbidden): made-up",
      "turn it on at https://console.cloud.google.com",
    ],
  ])(
    "%s can follow a server error gog retried, so the note stays, with Drive's cause, its repair and the person's next step",
    async (_label, exitCode, message, repair) => {
      const { ending, note } = await folderAsked(gogError(exitCode, message));
      expect(note).toBe("asked");
      expect(ending.kind).toBe("unconfirmed");
      const cause = "cause" in ending ? ending.cause : "";
      expect(cause).toStartWith("gog could not make the new Keep folder.");
      expect(cause).toContain(message);
      expect(cause).toContain(repair);
      expect(cause).toEndWith(
        'gog can send a request twice, so the folder may exist all the same, and Setup does not ask again. Do that repair first. Drive can list a new folder late, so wait a few minutes, then look in Drive for a folder named Content Studio. If it is there, put its ID in the keep-folder Setting. If it is not, run gog --account <keep-account> drive mkdir "Content Studio". Then run agent-content-studio setup again.',
      );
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
    ["a panic, which also exits 2", exitedTwo("panic: made-up\n")],
    ["a SIGQUIT, which also exits 2", exitedTwo("SIGQUIT: quit\nPC=0x0\n")],
    ["an exit 2 with no output", exitedTwo("")],
    [
      "an exit 2 whose usage words are only on stderr",
      exitedTwo("made-up usage error"),
    ],
    [
      "an exit 2 whose JSON error has another code",
      exitedTwo("", '{"error":{"code":8,"message":"made-up"}}'),
    ],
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

  test("a refusal whose note Setup cannot remove names the whole file that blocks the next run", async () => {
    const { ending } = await ranKeepFix(
      folder,
      [noFolder, gogError(10, "made-up refusal")],
      { folderState: folderStateWith({ release: stuck }) },
    );
    expect(ending.kind).toBe("person");
    expect(saidOf(ending)).toContain("made-up refusal");
    expect(saidOf(ending)).toContain(
      `Setup could not remove ${madeUpNote} from its state folder (EACCES). Delete that file, or the next run makes no folder.`,
    );
  });
});

describe("a gog that never started looking", () => {
  test("is a refusal with a repair, and no folder is asked for", async () => {
    const { ending, asked } = await ranKeepFix(folder, [notStarted]);
    expect(ending.kind).toBe("person");
    expect(saidOf(ending)).toContain("gog is not installed. Install gog. Then");
    expect(asked).toHaveLength(1);
  });

  test.each(["keep.client.present", "keep.account.signed-in"] as const)(
    "leaves %s unconfirmed with its cause, as before",
    async (id) => {
      const { ending, asked } = await ranKeepFix(id, [notStarted]);
      expect(ending).toEqual({
        kind: "unconfirmed",
        cause: "gog is not installed.",
      });
      expect(asked).toHaveLength(1);
    },
  );
});

describe("a folder ID Setup can save", () => {
  const savedWith = async (state: Parameters<typeof folderStateWith>[0]) => {
    const { ending } = await ranKeepFix(
      folder,
      [endingFrom("folder-search-one")],
      {
        folderState: folderStateWith(state),
      },
    );
    if (ending.kind !== "setting") throw new Error(ending.kind);
    return ending.saved?.();
  };

  test("removes the note once it is saved", async () => {
    expect(await savedWith({})).toEqual({ kind: "released" });
  });

  test("with a note Setup cannot remove says the Setting is saved and names the file", async () => {
    expect(await savedWith({ release: stuck })).toEqual({
      kind: "stuck",
      said: `Setup saved the keep-folder Setting. Setup could not remove ${madeUpNote} from its state folder (EACCES). Delete that file, or a later run that needs a new folder makes none.`,
    });
  });
});

describe("the note that Setup asked Drive", () => {
  test("a note Setup cannot read is a refusal with a repair, never not asked", async () => {
    const { ending, asked } = await ranKeepFix(folder, [noFolder], {
      folderState: folderStateWith({
        asked: () => ({ kind: "unreadable", cause: "EACCES" }),
      }),
    });
    expect(ending).toMatchObject({
      kind: "person",
      said: `Setup could not read ${madeUpNote} in its state folder (EACCES), so it cannot tell whether it asked Drive for this folder before, and it made none. Give your user read permission on that file and folder, then run agent-content-studio setup again.`,
    });
    expect(asked).toHaveLength(1);
  });

  test("a note Setup could neither confirm nor remove is named, and Drive is not asked", async () => {
    const { ending, asked } = await ranKeepFix(folder, [noFolder], {
      folderState: folderStateWith({
        ask: () => "left-behind",
        release: stuck,
      }),
    });
    expect(ending.kind).toBe("person");
    expect(saidOf(ending)).toContain(`could not confirm ${madeUpNote} in`);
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
