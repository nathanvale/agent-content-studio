import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pinnedBun } from "./fakes/checkout.ts";
import { keepAccount } from "./fakes/keep-checks-gog.ts";
import { fakeKeepGog } from "./fakes/keep-gog.ts";
import { studioAccount } from "./fakes/studio-checks.ts";
import { fakeNlm } from "./fakes/studio-nlm.ts";
import { miseWhichFindsNone } from "./program-ready.ts";
import { testFolder } from "./test-folder.ts";

const cli = join(import.meta.dir, "../../src/cli.ts");

function toolsListed(installed: boolean): string {
  const listed = pinnedBun(installed);
  if (listed.kind !== "listed") throw new Error("mise listed no tools.");
  return listed.stdout;
}

export function setupCli(tools: {
  readonly nlm: Parameters<typeof fakeNlm>[0];
  readonly gog: Parameters<typeof fakeKeepGog>[0];
  readonly fromMise?: boolean;
  readonly environment?: Readonly<Record<string, string>>;
  readonly settings?: Readonly<Record<string, string>>;
}) {
  const root = testFolder("setup-cli-");
  const nlm = fakeNlm(tools.nlm);
  const gog = fakeKeepGog(tools.gog);
  const state = join(root, "state");
  mkdirSync(join(state, "agent-content-studio"), { recursive: true });
  const settings = join(state, "agent-content-studio", "settings.json");
  writeFileSync(
    settings,
    JSON.stringify(
      tools.settings ?? {
        "studio-account": studioAccount,
        "keep-account": keepAccount,
      },
    ),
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
      : [miseWhichFindsNone, "echo '{}'"],
  );
  const programs =
    tools.fromMise === true ? [root] : [root, nlm.root, gog.root];
  const run = (...args: readonly string[]) => {
    const child = Bun.spawn([process.execPath, cli, ...args], {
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
    run,
    start: (...args: readonly string[]) => run("setup", ...args),
    root,
    stateRoot: join(state, "agent-content-studio"),
    settings: (): unknown => JSON.parse(readFileSync(settings, "utf8")),
  };
}
