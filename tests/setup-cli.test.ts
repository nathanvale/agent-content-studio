import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readFileSync, watch, writeFileSync } from "node:fs";
import { join } from "node:path";
import { boundedWait } from "./support/bounded-wait.ts";
import { keepAccount } from "./support/fakes/keep-checks-gog.ts";
import { fakeKeepGog } from "./support/fakes/keep-gog.ts";
import { studioAccount } from "./support/fakes/studio-checks.ts";
import { fakeNlm } from "./support/fakes/studio-nlm.ts";
import { processLives } from "./support/program-state.ts";
import { testFolder } from "./support/test-folder.ts";

setDefaultTimeout(90_000);

const cli = join(import.meta.dir, "../src/cli.ts");

function mac(tools: {
  readonly nlm: Parameters<typeof fakeNlm>[0];
  readonly gog: Parameters<typeof fakeKeepGog>[0];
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
  for (const [tool, says] of [
    ["mise", "{}"],
    ["bun", ""],
  ] as const)
    writeFileSync(join(root, tool), `#!/bin/sh\necho '${says}'\n`, {
      mode: 0o755,
    });
  const start = (...args: readonly string[]) => {
    const child = Bun.spawn([process.execPath, cli, "setup", ...args], {
      cwd: root,
      env: {
        PATH: `${root}:${nlm.root}:${gog.root}:/usr/bin:/bin`,
        HOME: root,
        XDG_STATE_HOME: state,
        DISPLAY: "made-up-display",
        NO_COLOR: "1",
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
    start,
    settings: (): unknown => JSON.parse(readFileSync(settings, "utf8")),
  };
}

async function waitingChild(
  folder: string,
  pid: () => number,
  ended: Promise<unknown>,
) {
  const seen = Promise.withResolvers<number>();
  const look = () => {
    if (pid() !== 0) seen.resolve(pid());
  };
  const watcher = watch(folder, look);
  look();
  try {
    return await boundedWait(
      [
        seen.promise,
        ended.then((ran) => {
          throw new Error(`Setup ended first: ${JSON.stringify(ran)}`);
        }),
      ],
      { limitMilliseconds: 60_000, what: "The made-up browser's start" },
    );
  } finally {
    watcher.close();
  }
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
      pid: (each: ReturnType<typeof mac>) => each.nlm.browserPid(),
      root: (each: ReturnType<typeof mac>) => each.nlm.root,
    },
    {
      label: "Google",
      tools: {
        ...ready,
        gog: { check: "auth-list-check-other-account", signInSleeps: 60 },
      } as const,
      pid: (each: ReturnType<typeof mac>) => each.gog.childPid(),
      root: (each: ReturnType<typeof mac>) => each.gog.root,
    },
  ])(
    "stopping Setup in the middle of the $label sign-in stops the sign-in with its browser, and starts nothing after it",
    async ({ tools, pid, root }) => {
      const each = mac(tools);
      const { child, ended } = each.start();
      const browser = await waitingChild(root(each), () => pid(each), ended);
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
    const making = await waitingChild(
      each.gog.root,
      () => each.gog.childPid(),
      ended,
    );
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
});
