import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { startedProgram } from "./support/program-ready.ts";
import { processLives } from "./support/program-state.ts";
import { setupCli } from "./support/setup-cli.ts";

setDefaultTimeout(90_000);

const ready = {
  nlm: { check: "signed-in" },
  gog: {},
} as const;

describe("through src/cli.ts, with made-up nlm, gog, mise and bun alone on PATH", () => {
  test.each([
    {
      label: "NotebookLM",
      tools: {
        ...ready,
        nlm: {
          check: "expired",
          signIn: { output: "sign-in-done", sleepSeconds: 60 },
        },
      } as const,
      root: (each: ReturnType<typeof setupCli>) => each.nlm.root,
    },
    {
      label: "Google",
      tools: {
        ...ready,
        gog: { check: "auth-list-check-other-account", signInSleeps: 60 },
      } as const,
      root: (each: ReturnType<typeof setupCli>) => each.gog.root,
    },
  ])(
    "stopping Setup in the middle of the $label sign-in stops the sign-in with its browser, and starts nothing after it",
    async ({ tools, root }) => {
      const each = setupCli(tools);
      const { child, ended } = each.start();
      const browser = await startedProgram(root(each), {
        ended,
        calls: each.calls,
      });
      expect(processLives(browser)).toBe(true);
      child.kill("SIGTERM");
      const ran = await ended;
      expect(ran.exitCode, ran.printed).toBe(143);
      expect(processLives(browser)).toBe(false);
      expect(each.gog.callsWith("drive mkdir")).toEqual([]);
      expect(ran.printed).not.toContain("example.com");
    },
  );

  test("a run killed after Drive made the folder and before its ID was saved leaves one folder, which the next run saves", async () => {
    const each = setupCli({ ...ready, gog: { madeSleeps: 60 } });
    const { child, ended } = each.start();
    const making = await startedProgram(each.gog.root, {
      ended,
      calls: each.calls,
    });
    child.kill("SIGKILL");
    await ended;
    process.kill(making, "SIGKILL");
    expect(each.settings()).not.toHaveProperty("keep-folder");
    const next = await each.start().ended;
    expect(each.settings(), next.printed).toMatchObject({
      "keep-folder": "made-up-keep-folder-02",
    });
    expect(each.gog.callsWith("drive mkdir")).toHaveLength(1);
    expect(next.printed).not.toContain("made-up-keep-folder");
  });

  test("setup --no-input starts neither sign-in and lists both steps", async () => {
    const each = setupCli({
      nlm: { check: "expired" },
      gog: { check: "auth-list-check-other-account" },
    });
    const ran = await each.start("--no-input").ended;
    expect(ran.exitCode, ran.printed).toBe(3);
    expect(ran.printed).toContain(
      "With --no-input Setup starts no sign-in: studio.signed-in, keep.account.signed-in.",
    );
    expect(each.nlm.calls().toSorted()).toEqual(["--version", "login --check"]);
    expect(each.gog.callsWith("auth add")).toEqual([]);
  });

  test("nlm and gog that Setup's own mise install adds are found through mise in the same run, although neither is on PATH", async () => {
    const each = setupCli({
      nlm: {
        check: "expired",
        signIn: { output: "sign-in-done", leaves: "signed-in" },
      },
      gog: {},
      fromMise: true,
    });
    const ran = await each.start("--json").ended;
    expect(ran.exitCode, ran.printed).toBe(0);
    expect(ran.printed).not.toContain("not on PATH");
    expect(each.nlm.calls()).toContain("login");
    expect(each.settings()).toHaveProperty("keep-folder");
  });
});
