import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { keepAccount } from "./support/fakes/keep-checks-gog.ts";
import { studioAccount } from "./support/fakes/studio-checks.ts";
import { setupCli } from "./support/setup-cli.ts";

setDefaultTimeout(60_000);

const clientFile = JSON.stringify({
  installed: {
    client_id: "made-up-client-name",
    client_secret: "made-up-client-words",
  },
});

function textUnder(folder: string): string {
  return readdirSync(folder, { recursive: true, encoding: "utf8" })
    .map((name) => join(folder, name))
    .filter((path) => statSync(path).isFile())
    .map((path) => readFileSync(path, "utf8"))
    .join("\n");
}

test("src/cli.ts takes all three flags: both accounts are saved, gog gets the client file, and no copy of it stays in Setup's state", async () => {
  const each = setupCli({
    nlm: { check: "signed-in" },
    gog: { status: "auth-status-no-client" },
    settings: {},
  });
  const file = join(each.root, "private-name.json");
  writeFileSync(file, clientFile);
  const ran = await each.start(
    "--studio-account",
    studioAccount,
    "--keep-account",
    keepAccount,
    "--google-client",
    file,
  ).ended;
  expect(ran.exitCode, ran.printed).toBe(0);
  expect(each.settings()).toEqual({
    "studio-account": studioAccount,
    "keep-account": keepAccount,
    "keep-folder": "made-up-keep-folder-02",
  });
  expect(each.gog.handed()).toBe(clientFile);
  const state = textUnder(each.stateRoot);
  expect(state).toContain("keep-folder");
  expect(state).not.toMatch(/made-up-client|private-name/);
  expect(ran.printed).not.toMatch(/made-up-client|private-name|example\.com/);
});

describe("src/cli.ts tells from the environment whether the person can use this screen", () => {
  const remote = "gog auth add --remote";

  test.each([
    [{ SSH_CONNECTION: "made-up 22" }, "SSH_CONNECTION is set"],
    [{ SSH_CLIENT: "made-up 22" }, "SSH_CLIENT is set"],
    [{ SSH_TTY: "made-up-terminal" }, "SSH_TTY is set"],
  ] as const)(
    "%o: nlm's sign-in is the person's and gog's is remote",
    async (environment, cause) => {
      const each = setupCli({
        nlm: { check: "expired" },
        gog: { check: "auth-list-check-other-account" },
        environment,
      });
      const { printed } = await each.start("plan", "--json").ended;
      expect(printed).toContain(remote);
      expect(printed).toContain(cause);
      expect(printed).not.toContain('"nlm login"');
      expect(printed).not.toContain(Object.values(environment).join(""));
    },
  );

  test("no display counts on Linux alone", async () => {
    const each = setupCli({
      nlm: { check: "expired" },
      gog: { check: "auth-list-check-other-account" },
      environment: { DISPLAY: "" },
    });
    const { printed } = await each.start("plan", "--json").ended;
    expect(printed.includes(remote)).toBe(process.platform === "linux");
  });
});
