import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  driveKeepChecksFor,
  keepCredentialQuestion,
} from "../src/commands/keep-wiring.ts";
import { keepFixes } from "../src/drive/keep-fixes.ts";
import { keepAccountQuestion } from "../src/settings/rules.ts";
import {
  keepAccount,
  keepCheckOutput,
  keepFolder,
  noFolderState,
} from "./support/fakes/keep-checks-gog.ts";
import { fakeKeepGog } from "./support/fakes/keep-gog.ts";
import { processLives } from "./support/program-state.ts";
import { skeleton } from "./support/skeleton.ts";
import { foundAt } from "./support/program-ready.ts";

setDefaultTimeout(30_000);

type Script = Parameters<typeof fakeKeepGog>[0];

const bothSettings = { "keep-account": keepAccount, "keep-folder": keepFolder };
const accountOnly = { "keep-account": keepAccount };
const now = () => Date.parse("2026-12-20T09:00:00Z");

function mac(
  script: Script,
  options: {
    readonly settings?: Readonly<Record<string, string>>;
    readonly signInMilliseconds?: number;
    readonly noScreen?: boolean;
  } = {},
) {
  const fake = fakeKeepGog(script);
  const studio = skeleton({
    questions: [keepAccountQuestion],
    files: [keepCredentialQuestion],
    checks: (inspect, files) =>
      driveKeepChecksFor(
        studio.stateRoot,
        foundAt(fake.gog),
        {
          timeoutMilliseconds: 10_000,
          now,
          ...(options.signInMilliseconds === undefined
            ? {}
            : { signInMilliseconds: options.signInMilliseconds }),
        },
        { PATH: `${fake.root}:/usr/bin:/bin` },
        options.noScreen === true
          ? { ok: false, cause: "this run came in over SSH" }
          : { ok: true },
      )(inspect, files),
  });
  mkdirSync(studio.stateRoot, { recursive: true });
  const settings = join(studio.stateRoot, "settings.json");
  writeFileSync(settings, JSON.stringify(options.settings ?? bothSettings));
  return {
    fake,
    studio,
    settings: (): unknown => JSON.parse(readFileSync(settings, "utf8")),
    file: (text: string) => {
      const path = join(studio.home, "private-name.json");
      writeFileSync(path, text);
      return path;
    },
  };
}

const argvOf = (fixture: string) => keepCheckOutput(fixture).args.join(" ");

const signedOut = {
  check: "auth-list-check-other-account",
  signInLeaves: "auth-list-check",
} as const;

describe("setup hands the person the Google sign-in for the keep-account Setting's account", () => {
  test("starts gog auth add once, for Drive files alone and 10 minutes, and is ready when that account signed in; a rerun starts none", async () => {
    const { fake, studio } = mac(signedOut);
    const result = await studio.run(["setup"]);
    expect(result, result.message).toMatchObject({
      causeCode: "SUCCESS_COMPLETED",
      data: { fixed: ["keep.account.signed-in"], status: "pass" },
    });
    expect(await studio.run(["setup"])).toMatchObject({
      causeCode: "SUCCESS_UNCHANGED",
    });
    expect(fake.callsWith("auth add")).toEqual([argvOf("sign-in-done")]);
    expect(studio.outputs.join("")).not.toMatch(/example\.com|made-up=/);
  });

  test("another account signing in saves nothing, stays a fail and names neither account", async () => {
    const { fake, studio } = mac({
      check: "auth-list-check-other-account",
      signIn: "sign-in-other-account",
    });
    const result = await studio.run(["setup"]);
    expect(result).toMatchObject({
      causeCode: "DOMAIN_SETUP_UNFINISHED",
      exitCode: 3,
    });
    expect(result.message).toContain(
      "The browser signed in to a different account, so gog saved nothing.",
    );
    expect(result.message).toContain("keep.account.signed-in fail");
    expect(fake.callsWith("auth add")).toHaveLength(1);
    expect(studio.outputs.join("")).not.toMatch(/example\.com|made-up=/);
  });

  test("a sign-in gog reports done for an account that is still not listed is a fail, not ready", async () => {
    const { studio } = mac({ check: "auth-list-check-other-account" });
    const result = await studio.run(["setup"]);
    expect(result).toMatchObject({ causeCode: "DOMAIN_SETUP_UNFINISHED" });
    expect(result.message).toContain("keep.account.signed-in fail");
  });

  test.each([
    ["gog's own time limit", { signIn: "sign-in-timeout" }, 600_000],
    ["Setup's time limit", { signInSleeps: 60 }, 700],
  ] as const)(
    "a sign-in nobody finishes ends at %s and says what to do next",
    async (_label, script, signInMilliseconds) => {
      const { fake, studio } = mac(
        { check: signedOut.check, ...script },
        { signInMilliseconds },
      );
      const result = await studio.run(["setup"]);
      expect(result).toMatchObject({
        causeCode: "DOMAIN_SETUP_UNFINISHED",
        effects: { completed: ["keep.account.signed-in"], uncertain: [] },
      });
      expect(result.message).toContain(
        `Nobody finished the Google sign-in within ${signInMilliseconds === 700 ? "0.7 seconds" : "10 minutes"}`,
      );
      if ("signInSleeps" in script)
        expect(processLives(fake.childPid())).toBe(false);
    },
  );

  test("a sign-in the person refused gives the way to try again, without gog's words", async () => {
    const { studio } = mac({ ...signedOut, signIn: "sign-in-refused" });
    const { message } = await studio.run(["setup"]);
    expect(message).toContain("gog auth add exited 1 without signing in");
    expect(message).not.toContain("access_denied");
  });

  test.each([
    { args: ["setup", "--no-input"], causeCode: "DOMAIN_SETUP_CHECK_FAILED" },
    { args: ["setup", "plan"], causeCode: "SUCCESS_UNCHANGED" },
    { args: ["doctor"], causeCode: "DOMAIN_SETUP_CHECK_FAILED" },
  ])("$args starts no sign-in", async ({ args, causeCode }) => {
    const { fake, studio } = mac({ check: "auth-list-check-other-account" });
    expect(await studio.run(args)).toMatchObject({ causeCode });
    expect(fake.callsWith("auth add")).toEqual([]);
  });

  test("a sign-in that covers more than Drive is never replaced", async () => {
    const { fake, studio } = mac({
      check: "auth-list-check-expired-with-gmail",
    });
    expect(await studio.run(["setup"])).toMatchObject({
      causeCode: "DOMAIN_SETUP_CHECK_FAILED",
    });
    expect(fake.callsWith("auth add")).toEqual([]);
  });
});

describe("with no usable screen the Google sign-in goes through gog's two remote steps", () => {
  test("Setup prints the address the person must open and the second step, and waits for nobody", async () => {
    const { fake, studio } = mac(signedOut, { noScreen: true });
    const { message, causeCode } = await studio.run(["setup"]);
    expect(causeCode).toBe("DOMAIN_SETUP_UNFINISHED");
    expect(message).toContain("this run came in over SSH");
    expect(message).toContain(
      "open https://accounts.google.com/o/oauth2/auth?made-up=remote-address and",
    );
    expect(message).toContain(
      "gog auth add <keep-account> --services drive --drive-scope file --remote --step 2 --auth-url '<the copied address>'",
    );
    expect(message).not.toContain("example.com");
    expect(fake.callsWith("auth add")).toEqual([argvOf("remote-start")]);
  });

  test.each(["remote-start-other-site", "remote-start-failed"])(
    "%s prints no address",
    async (remote) => {
      const { studio } = mac({ ...signedOut, remote }, { noScreen: true });
      const { message } = await studio.run(["setup"]);
      expect(message).toContain("gog gave no Google sign-in address");
      expect(message).not.toContain("https://");
    },
  );

  test("the plan shows the remote step without starting it", async () => {
    const { fake, studio } = mac(signedOut, { noScreen: true });
    expect((await studio.run(["setup", "plan"])).message).toContain(
      "keep.account.signed-in: gog auth add --remote (needs the person)",
    );
    expect(fake.callsWith("auth add")).toEqual([]);
  });
});

const clientFile = JSON.stringify({
  installed: {
    client_id: "made-up-client-name",
    client_secret: "made-up-client-words",
  },
});

const noClient = { status: "auth-status-no-client" } as const;

describe("setup --google-client hands gog the Google client file", () => {
  test("its bytes go to gog's standard input, and no output or argument names the file, its path or its words", async () => {
    const { fake, studio, file, settings } = mac(noClient);
    const result = await studio.run([
      "setup",
      "--google-client",
      file(clientFile),
    ]);
    expect(result, result.message).toMatchObject({
      causeCode: "SUCCESS_COMPLETED",
      data: { fixed: ["keep.client.present"] },
    });
    expect(fake.handed()).toBe(clientFile);
    expect(fake.callsWith("credentials set")).toEqual([
      argvOf("credential-set"),
    ]);
    expect([...studio.outputs, ...fake.calls()].join("")).not.toMatch(
      /private-name|made-up-client/,
    );
    expect(settings()).toEqual(bothSettings);
  });

  test.each([
    ["not JSON", "made-up-client-words {", "it is not a UTF-8 JSON file"],
    [
      "no secret",
      JSON.stringify({ installed: { client_id: "made-up-client-name" } }),
      "it holds no Desktop app client with a client_id and a client_secret",
    ],
    [
      "a Web client",
      clientFile.replace("installed", "web"),
      "it holds a Web application client",
    ],
  ])(
    "%s is refused before gog runs, and its words are not printed",
    async (_label, text, cause) => {
      const { fake, studio, file } = mac(noClient);
      const result = await studio.run(["setup", "--google-client", file(text)]);
      expect(result).toMatchObject({ causeCode: "DOMAIN_SETUP_INPUT_NEEDED" });
      expect(result.message).toContain(cause);
      expect(fake.calls()).toEqual([""]);
      expect(studio.outputs.join("")).not.toMatch(/private-name|made-up-/);
    },
  );

  test("a client gog already has is never replaced, and Setup says the file was not used", async () => {
    const { fake, studio, file } = mac({});
    const result = await studio.run([
      "setup",
      "--google-client",
      file(clientFile),
    ]);
    expect(result).toMatchObject({ causeCode: "SUCCESS_UNCHANGED" });
    expect(result.message).toContain("Setup did not use --google-client");
    expect(fake.callsWith("credentials set")).toEqual([]);
  });

  test("a file gog refuses is a fail without gog's words", async () => {
    const { studio, file } = mac({
      ...noClient,
      credentialSet: "credential-set-refused",
    });
    const { message } = await studio.run([
      "setup",
      "--google-client",
      file(clientFile),
    ]);
    expect(message).toContain("gog did not take the Google client file");
    expect(message).not.toContain("made-up");
  });

  test("without the flag the client stays the person's step, and nothing runs", async () => {
    const { fake, studio } = mac(noClient);
    const result = await studio.run(["setup"]);
    expect(result).toMatchObject({ causeCode: "DOMAIN_SETUP_CHECK_FAILED" });
    expect(result.message).toContain("setup --google-client <the client file>");
    expect(fake.callsWith("credentials set")).toEqual([]);
  });
});

describe("setup makes the Keep folder once", () => {
  test("with keep-folder unset it makes one folder in the account's Drive and saves its ID; a rerun makes none", async () => {
    const { fake, studio, settings } = mac({}, { settings: accountOnly });
    const result = await studio.run(["setup"]);
    expect(result, result.message).toMatchObject({
      causeCode: "SUCCESS_COMPLETED",
      data: { fixed: ["keep.folder.ready"], written: ["keep-folder"] },
    });
    const saved = { ...accountOnly, "keep-folder": "made-up-keep-folder-02" };
    expect(settings()).toEqual(saved);
    expect(await studio.run(["setup"])).toMatchObject({
      causeCode: "SUCCESS_UNCHANGED",
    });
    expect(settings()).toEqual(saved);
    expect(fake.callsWith("drive search")).toEqual([
      argvOf("folder-search-none"),
    ]);
    expect(fake.callsWith("drive mkdir")).toEqual([argvOf("folder-made")]);
    expect(studio.outputs.join("")).not.toContain("made-up-keep-folder");
  });

  test("a folder Drive made without confirming it is found by the next run, which makes no second one", async () => {
    const { fake, studio, settings } = mac(
      { made: "folder-made-no-answer" },
      { settings: accountOnly },
    );
    const first = await studio.run(["setup"]);
    expect(first).toMatchObject({ causeCode: "DOMAIN_CHANGE_UNCONFIRMED" });
    expect(first.message).toContain(
      "Drive did not confirm the new Keep folder",
    );
    expect(settings()).toEqual(accountOnly);
    expect(await studio.run(["setup"])).toMatchObject({
      causeCode: "SUCCESS_COMPLETED",
      data: { written: ["keep-folder"] },
    });
    expect(fake.callsWith("drive mkdir")).toHaveLength(1);
  });

  test.each([
    ["folder-search-two", "more than one folder named"],
    ["folder-search-offline", "could not look in Drive"],
  ])("%s makes none and saves none", async (search, cause) => {
    const { fake, studio, settings } = mac(
      { search },
      { settings: accountOnly },
    );
    expect((await studio.run(["setup"])).message).toContain(cause);
    expect(fake.callsWith("drive mkdir")).toEqual([]);
    expect(settings()).toEqual(accountOnly);
  });

  test.each(["drive-get-missing", "drive-get-folder-read-only"])(
    "a keep-folder that is set but fails (%s) is never replaced",
    async (folder) => {
      const { fake, studio, settings } = mac({ folder });
      expect(await studio.run(["setup"])).toMatchObject({
        causeCode: "DOMAIN_SETUP_CHECK_FAILED",
      });
      expect(fake.callsWith("drive search")).toEqual([]);
      expect(fake.callsWith("drive mkdir")).toEqual([]);
      expect(settings()).toEqual(bothSettings);
    },
  );
});

describe("what a Keep Fix does when the Mac changed after Setup looked", () => {
  test("a Google client that gog got in the meantime is left alone, because the Fix looks again before it hands one over", async () => {
    const asked: string[] = [];
    const fix = keepFixes({
      account: { ok: true, value: keepAccount },
      folderUnset: false,
      folderState: noFolderState,
      credential: new TextEncoder().encode(clientFile),
      start: (_change, args) => {
        asked.push(args.join(" "));
        const { exitCode, stdout, stderr } = keepCheckOutput("auth-status");
        return Promise.resolve({
          kind: "exited",
          exitCode: exitCode ?? 1,
          stdout,
          stderr,
        });
      },
      signIn: { ok: true },
      signInMilliseconds: 600_000,
      clientChosen: false,
    })["keep.client.present"];
    expect(
      await fix?.run(() => Promise.reject(new Error("no program runs here"))),
    ).toEqual({ kind: "ended", exitCode: 0, said: "" });
    expect(asked).toEqual([argvOf("auth-status")]);
  });
});

describe("the whole Keep order", () => {
  const fresh = { ...noClient, ...signedOut } as const;

  test("client, then sign-in, then folder, with a look between, on a Mac with only an account", async () => {
    const { fake, studio, file } = mac(fresh, { settings: accountOnly });
    const result = await studio.run([
      "setup",
      "--google-client",
      file(clientFile),
    ]);
    expect(result, result.message).toMatchObject({
      causeCode: "SUCCESS_COMPLETED",
      data: {
        fixed: [
          "keep.client.present",
          "keep.account.signed-in",
          "keep.folder.ready",
        ],
      },
    });
    const steps = ["credentials set", "auth add", "drive mkdir", "drive get"];
    expect(
      fake
        .calls()
        .flatMap((call) => steps.filter((step) => call.includes(step))),
    ).toEqual(steps);
  });

  test("the plan lists every later step and which need the person, and runs only reads", async () => {
    const { fake, studio, settings } = mac(fresh, { settings: {} });
    const result = await studio.run(["setup", "plan"]);
    expect(result).toMatchObject({
      causeCode: "SUCCESS_UNCHANGED",
      data: {
        questions: [{ flag: "--keep-account" }],
      },
    });
    expect(result.message).toContain("gog auth add (needs the person)");
    expect(result.message).toContain("keep.folder.ready: gog drive mkdir");
    expect(settings()).toEqual({});
    expect(
      fake.calls().filter((call) => !call.includes("auth credentials list")),
    ).toEqual([]);
  });

  test("with keep-folder set, the plan lists no folder step for later", async () => {
    const { studio } = mac({ check: signedOut.check });
    const { message } = await studio.run(["setup", "plan"]);
    expect(message).toContain("gog auth add (needs the person)");
    expect(message).not.toContain("mkdir");
  });

  test("a sign-in check that cannot tell starts no sign-in and makes no folder", async () => {
    const { fake, studio } = mac(
      { check: "auth-list-check-offline" },
      { settings: accountOnly },
    );
    expect(await studio.run(["setup"])).toMatchObject({
      causeCode: "TRANSIENT_NOT_STARTED",
      exitCode: 75,
    });
    expect(fake.callsWith("auth add")).toEqual([]);
    expect(fake.callsWith("drive mkdir")).toEqual([]);
  });
});
