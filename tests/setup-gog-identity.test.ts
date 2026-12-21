import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { keepAccount, keepFolder } from "./support/fakes/keep-checks-gog.ts";
import { setupCli } from "./support/setup-cli.ts";
import { makePreview, skeleton } from "./support/skeleton.ts";

setDefaultTimeout(60_000);

const signedOut = {
  check: "auth-list-check-other-account",
  signInLeaves: "auth-list-check",
} as const;

describe("a variable that makes gog act as somebody else never decides what Setup does", () => {
  test.each(["screen", "ssh"])(
    "GOG_CLIENT set (%s): Setup starts no gog sign-in, because gog would save that client for the account everywhere, and gives the person the step",
    async (place) => {
      const each = setupCli({
        nlm: { check: "signed-in" },
        gog: signedOut,
        environment: {
          GOG_CLIENT: "made-up-client",
          ...(place === "ssh" ? { SSH_TTY: "made-up-terminal" } : {}),
        },
      });
      const ran = await each.start().ended;
      expect(ran.exitCode, ran.printed).toBe(3);
      expect(each.gog.callsWith("auth add")).toEqual([]);
      expect(ran.printed).toContain("GOG_CLIENT is set");
      expect(ran.printed).toContain("Next (person): Run unset GOG_CLIENT");
      expect(ran.printed).not.toContain("made-up-client");
      const plan = await each.start("plan").ended;
      expect(plan.printed).not.toContain("gog auth add");
    },
  );

  test("an empty GOG_CLIENT is no client: the sign-in starts", async () => {
    const each = setupCli({
      nlm: { check: "signed-in" },
      gog: signedOut,
      environment: { GOG_CLIENT: " " },
    });
    const ran = await each.start().ended;
    expect(ran.exitCode, ran.printed).toBe(0);
    expect(each.gog.callsWith("auth add")).toHaveLength(1);
  });

  test("a token, another sign-in mode or another Google address in the environment reaches no gog call, and gog's own folder does", async () => {
    const each = setupCli({
      nlm: { check: "signed-in" },
      gog: signedOut,
      environment: {
        GOG_ACCESS_TOKEN: "made-up-words",
        GOG_AUTH_MODE: "adc",
        GOG_GOOGLE_API_BASE_URL: "http://127.0.0.1:9",
        GOG_HOME: "made-up-home",
      },
    });
    const ran = await each.start().ended;
    expect(ran.exitCode, ran.printed).toBe(0);
    expect(each.gog.callsWith("drive mkdir")).toHaveLength(1);
    expect(each.gog.environments()).toEqual(["||||made-up-home|"]);
    expect(ran.printed).not.toContain("made-up-words");
  });

  test("artifact promote asks Drive as the saved sign-in too, whatever the environment says", async () => {
    const studio = skeleton({ stateFolder: "state/agent-content-studio" });
    const artifact = await makePreview(studio, "run-identity");
    const each = setupCli({
      nlm: { check: "signed-in" },
      gog: { folder: "drive-get-folder-read-only" },
      environment: {
        XDG_STATE_HOME: join(studio.home, "state"),
        GOG_ACCESS_TOKEN: "made-up-words",
        GOG_AUTH_MODE: "adc",
        GOG_GOOGLE_API_BASE_URL: "http://127.0.0.1:9",
      },
    });
    writeFileSync(
      join(studio.stateRoot, "settings.json"),
      JSON.stringify({
        "keep-account": keepAccount,
        "keep-folder": keepFolder,
      }),
    );
    const ran = await each.run("artifact", "promote", artifact).ended;
    expect(ran.printed).toContain("can only read");
    expect(each.gog.callsWith("drive get")).toHaveLength(1);
    expect(each.gog.environments()).toEqual(["|||||"]);
  });
});
