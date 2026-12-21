import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pinnedBun } from "./support/fakes/checkout.ts";
import { keepAccount } from "./support/fakes/keep-checks-gog.ts";
import { fakeKeepGog } from "./support/fakes/keep-gog.ts";
import { studioAccount } from "./support/fakes/studio-checks.ts";
import { fakeNlm } from "./support/fakes/studio-nlm.ts";
import { startedProgram } from "./support/program-ready.ts";
import { processLives } from "./support/program-state.ts";
import { testFolder } from "./support/test-folder.ts";

setDefaultTimeout(90_000);

const cli = join(import.meta.dir, "../src/cli.ts");

function toolsListed(installed: boolean): string {
  const listed = pinnedBun(installed);
  if (listed.kind !== "listed") throw new Error("mise listed no tools.");
  return listed.stdout;
}

function mac(tools: {
  readonly nlm: Parameters<typeof fakeNlm>[0];
  readonly gog: Parameters<typeof fakeKeepGog>[0];
  readonly fromMise?: boolean;
  readonly environment?: Readonly<Record<string, string>>;
}) {
  const root = testFolder("setup-cli-");
  const nlm = fakeNlm(tools.nlm);
  const gog = fakeKeepGog(tools.gog);
  const state = join(root, "state");
  mkdirSync(join(state, "agent-content-studio"), { recursive: true });
  const settings = join(state, "agent-content-studio", "settings.json");
  writeFileSync(
    settings,
    JSON.stringify({
      "studio-account": studioAccount,
      "keep-account": keepAccount,
    }),
  );
  const installed = join(root, "installed");
  const script = (tool: string, lines: readonly string[]) =>
    writeFileSync(join(root, tool), ["#!/bin/sh", ...lines, ""].join("\n"), {
      mode: 0o755,
    });
  script("bun", ["exit 0"]);
  script(
    "mise",
    tools.fromMise === true
      ? [
          `[ -e "${installed}" ] && have=1`,
          'case "$*" in',
          `  install) : > "${installed}" ;;`,
          `  ls*) if [ "$have" ]; then echo '${toolsListed(true)}'; else echo '${toolsListed(false)}'; fi ;;`,
          `  "which nlm") [ "$have" ] || exit 1; echo "${nlm.nlm}" ;;`,
          `  "which gog") [ "$have" ] || exit 1; echo "${gog.gog}" ;;`,
          "  *) exit 64 ;;",
          "esac",
        ]
      : ["echo '{}'"],
  );
  const programs =
    tools.fromMise === true ? [root] : [root, nlm.root, gog.root];
  const start = (...args: readonly string[]) => {
    const child = Bun.spawn([process.execPath, cli, "setup", ...args], {
      cwd: root,
      env: {
        PATH: `${programs.join(":")}:/usr/bin:/bin`,
        HOME: root,
        XDG_STATE_HOME: state,
        DISPLAY: "made-up-display",
        NO_COLOR: "1",
        ...tools.environment,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const ended = Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]).then(([stdout, stderr, exitCode]) => ({
      printed: `${stdout}${stderr}`,
      exitCode,
    }));
    return { child, ended };
  };
  return {
    nlm,
    gog,
    calls: () => ({ nlm: nlm.calls(), gog: gog.calls() }),
    start,
    settings: (): unknown => JSON.parse(readFileSync(settings, "utf8")),
  };
}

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
      root: (each: ReturnType<typeof mac>) => each.nlm.root,
    },
    {
      label: "Google",
      tools: {
        ...ready,
        gog: { check: "auth-list-check-other-account", signInSleeps: 60 },
      } as const,
      root: (each: ReturnType<typeof mac>) => each.gog.root,
    },
  ])(
    "stopping Setup in the middle of the $label sign-in stops the sign-in with its browser, and starts nothing after it",
    async ({ tools, root }) => {
      const each = mac(tools);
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
    const each = mac({ ...ready, gog: { madeSleeps: 60 } });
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
    const each = mac({
      nlm: { check: "expired" },
      gog: { check: "auth-list-check-other-account" },
    });
    const ran = await each.start("--no-input").ended;
    expect(ran.exitCode, ran.printed).toBe(3);
    expect(ran.printed).toContain(
      "With --no-input Setup starts no sign-in: studio.signed-in, keep.account.signed-in.",
    );
    expect(each.nlm.calls()).toEqual(["login --check"]);
    expect(each.gog.callsWith("auth add")).toEqual([]);
  });

  test("nlm and gog that Setup's own mise install adds are found through mise in the same run, although neither is on PATH", async () => {
    const each = mac({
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
